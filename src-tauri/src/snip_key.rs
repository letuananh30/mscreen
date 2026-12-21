// A low-level keyboard hook, for keys that cannot be registered as hotkeys:
// - PrtScn, in the hotkeys that use it. Windows 11 opens Snipping Tool on PrtScn ("Use the Print screen key
//   to open screen capture", on by default) before a registered hotkey fires; the hook sees it first.
// - Win+Shift+S, taken away from Snipping Tool when the setting is on. Windows keeps that combination for
//   itself; the hook sees it first. Keyboard software such as Logi Options+ turns its screenshot key into
//   an injected Win+Shift+S, which the hook sees as well.
// - Esc while the capture overlay is up. The overlay never takes the keyboard, and another program may
//   hold Esc as a hotkey; the hook sees Esc before either.
//
// The hook runs in a helper process: this executable started with `KEY_HOOK_ARG`. Installed in the app's own
// process, Windows stops calling it (and every hook after it) while one of the app's windows has the focus,
// so PrtScn went to Snipping Tool whenever the library, the editor or the quick panel was in front. The app
// sends the helper the keys it wants on stdin, one line per change; the helper answers on stdout with what
// to start. The helper runs only while a key is wanted, and exits when the app closes its stdin or exits.

#[cfg(windows)]
use tauri_plugin_global_shortcut::Modifiers;
use tauri_plugin_global_shortcut::{Code, Shortcut};

use crate::flow::Mode;

use tauri::AppHandle;

/// Starts this executable as the keyboard hook helper instead of the app.
pub const KEY_HOOK_ARG: &str = "--key-hook";

#[cfg(windows)]
mod imp {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Child, ChildStdin, Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::mpsc::{self, Sender};
    use std::sync::{Mutex, OnceLock};
    use std::thread;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, SetWindowsHookExW, HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG,
        WH_KEYBOARD_LL, WM_KEYDOWN, WM_SYSKEYDOWN,
    };

    use crate::flow::{self, Mode, Origin};

    pub const WIN: u8 = 1;
    pub const SHIFT: u8 = 2;
    pub const CTRL: u8 = 4;
    pub const ALT: u8 = 8;

    fn code(mode: Mode) -> u8 {
        match mode {
            Mode::Region => 1,
            Mode::RegionCopy => 2,
            Mode::Fullscreen => 3,
            Mode::RecordRegion => 4,
            Mode::RecordFullscreen => 5,
        }
    }

    fn mode(code: u8) -> Option<Mode> {
        Some(match code {
            1 => Mode::Region,
            2 => Mode::RegionCopy,
            3 => Mode::Fullscreen,
            4 => Mode::RecordRegion,
            5 => Mode::RecordFullscreen,
            _ => return None,
        })
    }

    fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        m.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ---- The app's side ----

    /// What the app wants from the hook. Sent to the helper whole, as one line, on every change.
    struct Wanted {
        /// Win+Shift+S is taken over (the setting).
        snip: bool,
        /// Esc cancels the capture overlay (it is up).
        escape: bool,
        /// The PrtScn hotkeys, indexed by the modifiers held (the bits above): what each starts, as `code`
        /// gives it, or 0.
        print: [u8; 16],
    }

    impl Wanted {
        fn any(&self) -> bool {
            self.snip || self.escape || self.print.iter().any(|&c| c != 0)
        }

        fn line(&self) -> String {
            let print: Vec<String> = self.print.iter().map(u8::to_string).collect();
            format!("{} {} {}\n", u8::from(self.snip), u8::from(self.escape), print.join(","))
        }
    }

    struct Helper {
        child: Child,
        stdin: ChildStdin,
    }

    impl Helper {
        fn tell(&mut self, wanted: &Wanted) -> bool {
            self.stdin.write_all(wanted.line().as_bytes()).is_ok()
        }

        fn stop(mut self) {
            drop(self.stdin);
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static WANTED: Mutex<Wanted> = Mutex::new(Wanted { snip: false, escape: false, print: [0; 16] });
    static HELPER: Mutex<Option<Helper>> = Mutex::new(None);

    pub fn set(app: &AppHandle, on: bool) {
        lock(&WANTED).snip = on;
        sync(app);
    }

    /// Returns whether the hook is running, so the PrtScn hotkeys work.
    pub fn take_print_screen(app: &AppHandle, keys: Vec<(u8, Mode)>) -> bool {
        let empty = keys.is_empty();
        {
            let mut wanted = lock(&WANTED);
            wanted.print = [0; 16];
            for (mods, mode) in keys {
                wanted.print[(mods & 0xF) as usize] = code(mode);
            }
        }
        sync(app) || empty
    }

    pub fn hold_escape(app: &AppHandle, on: bool) {
        lock(&WANTED).escape = on;
        sync(app);
    }

    /// Starts the helper while any key is wanted and tells it which, stops it when none is. Returns whether
    /// it is running.
    fn sync(app: &AppHandle) -> bool {
        let _ = APP.set(app.clone());
        let wanted = lock(&WANTED);
        let mut helper = lock(&HELPER);
        if !wanted.any() {
            if let Some(h) = helper.take() {
                h.stop();
            }
            return false;
        }
        if let Some(h) = helper.as_mut() {
            if h.tell(&wanted) {
                return true;
            }
            // It is gone: start a new one.
            if let Some(h) = helper.take() {
                h.stop();
            }
        }
        *helper = start().and_then(|mut h| if h.tell(&wanted) { Some(h) } else { h.stop(); None });
        helper.is_some()
    }

    fn start() -> Option<Helper> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let exe = std::env::current_exe().ok()?;
        let mut child = Command::new(exe)
            .arg(super::KEY_HOOK_ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| eprintln!("mscreen: could not start the keyboard hook helper: {e}"))
            .ok()?;
        let stdin = child.stdin.take()?;
        let stdout = child.stdout.take()?;
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                handle(line.trim());
            }
        });
        Some(Helper { child, stdin })
    }

    /// Acts on a line from the helper, on the main thread as a registered hotkey would.
    fn handle(line: &str) {
        let Some(app) = APP.get() else { return };
        let handle = app.clone();
        if line == "cancel" {
            let _ = app.run_on_main_thread(move || flow::cancel_overlay(&handle));
        } else if let Some(mode) = line.strip_prefix("capture ").and_then(|c| c.parse().ok()).and_then(mode) {
            let _ = app.run_on_main_thread(move || flow::begin_capture(&handle, mode, Origin::Hotkey));
        }
    }

    // ---- The helper's side ----
    // Atomics, not a lock: the hook must answer at once, or Windows passes the key on without it.

    static PRINT: [AtomicU8; 16] = [const { AtomicU8::new(0) }; 16];
    static SNIP: AtomicBool = AtomicBool::new(false);
    static ESCAPE: AtomicBool = AtomicBool::new(false);
    /// Set when a key-down was swallowed, so its key-up (and auto-repeats) are swallowed too.
    static PRINT_TAKEN: AtomicBool = AtomicBool::new(false);
    static S_TAKEN: AtomicBool = AtomicBool::new(false);
    static ESC_TAKEN: AtomicBool = AtomicBool::new(false);
    /// Modifiers held, tracked from the events this hook sees: GetAsyncKeyState lags behind injected input
    /// (a Win+Shift+S sent by keyboard software arrives in one batch). A key typed for real puts it back in
    /// step with Windows first (`track`): a release this hook never saw, such as Win let go on the lock
    /// screen after Win+L, otherwise left Win held for good, and typing a capital S started a capture.
    static MODS: AtomicU8 = AtomicU8::new(0);
    /// Lines for the app, written by another thread so that the hook never waits on the pipe.
    static OUT: OnceLock<Mutex<Sender<String>>> = OnceLock::new();

    const VK_SNAPSHOT: u32 = 0x2C;
    const VK_ESCAPE: u32 = 0x1B;
    const VK_S: u32 = 0x53;
    /// An unassigned key, sent while Win is held so that releasing Win does not open the Start menu.
    const VK_MASK: u16 = 0xE8;

    fn modifier(vk: u32) -> u8 {
        match vk {
            0x5B | 0x5C => WIN,
            0x10 | 0xA0 | 0xA1 => SHIFT,
            0x11 | 0xA2 | 0xA3 => CTRL,
            0x12 | 0xA4 | 0xA5 => ALT,
            _ => 0,
        }
    }

    /// The modifiers Windows says are held right now, for a key typed for real.
    fn held_now() -> u8 {
        let down = |vk: u16| unsafe { GetAsyncKeyState(i32::from(vk)) } < 0;
        let mut mods = 0;
        if down(0x5B) || down(0x5C) {
            mods |= WIN;
        }
        if down(0x10) {
            mods |= SHIFT;
        }
        if down(0x11) {
            mods |= CTRL;
        }
        if down(0x12) {
            mods |= ALT;
        }
        mods
    }

    /// The modifiers held once key `vk` goes down or up. `held` is what Windows says was held before it:
    /// given for a key typed for real, which corrects any release or press this hook missed; None for an
    /// injected key, where Windows lags and only the events seen here can be trusted.
    pub(super) fn track(tracked: u8, held: Option<u8>, vk: u32, down: bool) -> u8 {
        let before = held.unwrap_or(tracked);
        match modifier(vk) {
            0 => before,
            bit if down => before | bit,
            bit => before & !bit,
        }
    }

    fn mask_win() {
        let key = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VK_MASK, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        let inputs = [key(0), key(KEYEVENTF_KEYUP)];
        unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    }

    fn tell(line: String) {
        if let Some(out) = OUT.get() {
            let _ = lock(out).send(line);
        }
    }

    fn start_capture(mode: Mode) {
        tell(format!("capture {}", code(mode)));
    }

    unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let key = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
            let msg = wparam as u32;
            let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            let injected = key.flags & LLKHF_INJECTED != 0;
            let held = (!injected).then(held_now);
            MODS.store(track(MODS.load(Ordering::SeqCst), held, key.vkCode, down), Ordering::SeqCst);
            if key.vkCode == VK_ESCAPE {
                if down && ESCAPE.load(Ordering::SeqCst) {
                    ESC_TAKEN.store(true, Ordering::SeqCst);
                    tell("cancel".into());
                    return 1;
                }
                if !down && ESC_TAKEN.swap(false, Ordering::SeqCst) {
                    return 1;
                }
            }
            if key.vkCode == VK_SNAPSHOT {
                if down {
                    if PRINT_TAKEN.load(Ordering::SeqCst) {
                        return 1;
                    }
                    let mods = MODS.load(Ordering::SeqCst);
                    if let Some(mode) = mode(PRINT[(mods & 0xF) as usize].load(Ordering::SeqCst)) {
                        PRINT_TAKEN.store(true, Ordering::SeqCst);
                        if mods & WIN != 0 {
                            mask_win();
                        }
                        start_capture(mode);
                        return 1;
                    }
                } else if PRINT_TAKEN.swap(false, Ordering::SeqCst) {
                    return 1;
                }
            }
            if key.vkCode == VK_S && SNIP.load(Ordering::SeqCst) {
                if down {
                    if S_TAKEN.load(Ordering::SeqCst) {
                        return 1;
                    }
                    if MODS.load(Ordering::SeqCst) == WIN | SHIFT {
                        S_TAKEN.store(true, Ordering::SeqCst);
                        mask_win();
                        start_capture(Mode::Region);
                        return 1;
                    }
                } else if S_TAKEN.swap(false, Ordering::SeqCst) {
                    return 1;
                }
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
    }

    /// Applies a line from the app (see `Wanted::line`).
    fn apply(line: &str) {
        let mut parts = line.split_whitespace();
        let snip = parts.next() == Some("1");
        let escape = parts.next() == Some("1");
        let codes: Vec<u8> = parts.next().unwrap_or("").split(',').map(|c| c.parse().unwrap_or(0)).collect();
        for (i, slot) in PRINT.iter().enumerate() {
            slot.store(codes.get(i).copied().unwrap_or(0), Ordering::SeqCst);
        }
        SNIP.store(snip, Ordering::SeqCst);
        ESCAPE.store(escape, Ordering::SeqCst);
    }

    /// The helper process: runs the hook until the app closes its stdin.
    pub fn helper() {
        let (tx, rx) = mpsc::channel::<String>();
        let _ = OUT.set(Mutex::new(tx));
        thread::spawn(move || {
            let mut out = std::io::stdout();
            for line in rx {
                if writeln!(out, "{line}").and_then(|_| out.flush()).is_err() {
                    std::process::exit(0);
                }
            }
        });
        thread::spawn(|| {
            for line in std::io::stdin().lock().lines() {
                match line {
                    Ok(line) => apply(&line),
                    Err(_) => break,
                }
            }
            // The app is gone, or no longer wants any key.
            std::process::exit(0);
        });
        let handle = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), std::ptr::null_mut(), 0) };
        if handle.is_null() {
            eprintln!("mscreen: could not install the keyboard hook for PrtScn, Win+Shift+S and Esc");
            std::process::exit(1);
        }
        // A low-level hook is called on the thread that installed it, through this message loop.
        let mut msg: MSG = unsafe { std::mem::zeroed() };
        while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {}
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// `apply` writes process-wide state: put back what was there, even when the test panics.
        struct Restore {
            snip: bool,
            escape: bool,
            print: [u8; 16],
        }

        impl Restore {
            fn save() -> Self {
                Self {
                    snip: SNIP.load(Ordering::SeqCst),
                    escape: ESCAPE.load(Ordering::SeqCst),
                    print: std::array::from_fn(|i| PRINT[i].load(Ordering::SeqCst)),
                }
            }
        }

        impl Drop for Restore {
            fn drop(&mut self) {
                SNIP.store(self.snip, Ordering::SeqCst);
                ESCAPE.store(self.escape, Ordering::SeqCst);
                for (slot, code) in PRINT.iter().zip(self.print) {
                    slot.store(code, Ordering::SeqCst);
                }
            }
        }

        /// Replays keys through `track`: (vk, down, injected), with what Windows says is held for real keys.
        fn replay(start: u8, keys: &[(u32, bool, bool, u8)]) -> u8 {
            keys.iter().fold(start, |mods, &(vk, down, injected, held)| track(mods, (!injected).then_some(held), vk, down))
        }

        const VK_LWIN: u32 = 0x5B;
        const VK_LSHIFT: u32 = 0xA0;

        #[test]
        fn a_capital_s_is_not_win_shift_s_after_a_missed_win_release() {
            // Win went down here, but its release was never seen (Win+L: it came on the lock screen).
            let stuck = replay(0, &[(VK_LWIN, true, false, 0)]);
            assert_eq!(stuck, WIN);
            // Typing a capital S in a chat: Shift, then S. Windows holds only Shift by the time S comes.
            let at_s = replay(stuck, &[(VK_LSHIFT, true, false, 0), (VK_S, true, false, SHIFT)]);
            assert_eq!(at_s, SHIFT, "Shift+S must not read as Win+Shift+S");
        }

        #[test]
        fn win_shift_s_from_keyboard_software_is_still_seen() {
            // Logi Options+ injects the whole combination at once, before Windows counts the keys as held.
            let at_s = replay(0, &[(VK_LWIN, true, true, 0), (VK_LSHIFT, true, true, 0), (VK_S, true, true, 0)]);
            assert_eq!(at_s, WIN | SHIFT);
            // Typed for real it is seen as well.
            let typed = replay(0, &[(VK_LWIN, true, false, 0), (VK_LSHIFT, true, false, WIN), (VK_S, true, false, WIN | SHIFT)]);
            assert_eq!(typed, WIN | SHIFT);
        }

        #[test]
        fn the_helper_reads_what_the_app_sends() {
            let _restore = Restore::save();
            let mut print = [0; 16];
            print[0] = code(Mode::Region);
            print[CTRL as usize] = code(Mode::Fullscreen);
            print[(CTRL | SHIFT) as usize] = code(Mode::RegionCopy);
            apply(&Wanted { snip: true, escape: false, print }.line());
            assert!(SNIP.load(Ordering::SeqCst));
            assert!(!ESCAPE.load(Ordering::SeqCst));
            let read: Vec<Option<Mode>> = PRINT.iter().map(|c| mode(c.load(Ordering::SeqCst))).collect();
            assert_eq!(read[0], Some(Mode::Region));
            assert_eq!(read[CTRL as usize], Some(Mode::Fullscreen));
            assert_eq!(read[(CTRL | SHIFT) as usize], Some(Mode::RegionCopy));
            assert_eq!(read.iter().filter(|m| m.is_some()).count(), 3);
        }
    }
}

/// Runs the keyboard hook helper (this executable started with `KEY_HOOK_ARG`) until the app is gone.
pub fn helper() {
    #[cfg(windows)]
    imp::helper();
}

/// Takes Win+Shift+S over when `on`, gives it back otherwise. Safe to call repeatedly.
pub fn set(app: &AppHandle, on: bool) {
    #[cfg(windows)]
    imp::set(app, on);
    #[cfg(not(windows))]
    let _ = (app, on);
}

/// Whether a hotkey's key is PrtScn, which the hook takes instead of a registered hotkey.
pub fn is_print_screen(shortcut: &Shortcut) -> bool {
    shortcut.key == Code::PrintScreen
}

/// Takes PrtScn over for these hotkeys (all PrtScn with some modifiers), so Snipping Tool does not open; an
/// empty list gives PrtScn back. Returns false when the hook could not be started: register them instead.
pub fn take_print_screen(app: &AppHandle, keys: &[(Shortcut, Mode)]) -> bool {
    #[cfg(windows)]
    {
        let bits = |m: Modifiers| {
            let mut b = 0;
            if m.intersects(Modifiers::SUPER | Modifiers::META) {
                b |= imp::WIN;
            }
            if m.contains(Modifiers::SHIFT) {
                b |= imp::SHIFT;
            }
            if m.contains(Modifiers::CONTROL) {
                b |= imp::CTRL;
            }
            if m.contains(Modifiers::ALT) {
                b |= imp::ALT;
            }
            b
        };
        imp::take_print_screen(app, keys.iter().map(|(s, mode)| (bits(s.mods), *mode)).collect())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, keys);
        false
    }
}

/// Esc cancels the capture overlay while `on`: from when the overlay shows until it hides.
pub fn hold_escape(app: &AppHandle, on: bool) {
    #[cfg(windows)]
    imp::hold_escape(app, on);
    #[cfg(not(windows))]
    let _ = (app, on);
}
