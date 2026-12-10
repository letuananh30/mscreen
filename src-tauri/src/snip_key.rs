// A low-level keyboard hook, for two keys that cannot be registered as hotkeys:
// - Win+Shift+S, taken away from Snipping Tool when the setting is on. Windows keeps that combination for
//   itself; the hook sees it first. Keyboard software such as Logi Options+ turns its screenshot key into
//   an injected Win+Shift+S, which the hook sees as well.
// - Esc while the capture overlay is up. The overlay never takes the keyboard, and another program may
//   hold Esc as a hotkey; the hook sees Esc before either.
// The hook runs only while one of them is wanted.

use tauri::AppHandle;

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::thread;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, HC_ACTION,
        KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_QUIT, WM_SYSKEYDOWN,
    };

    use crate::flow::{self, Mode, Origin};

    const VK_S: u32 = 0x53;
    /// An unassigned key, sent while Win is held so that releasing Win does not open the Start menu.
    const VK_MASK: u16 = 0xE8;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// The hook thread's id while the hook is installed; 0 when it is not.
    static THREAD: Mutex<u32> = Mutex::new(0);
    /// Set when the S key-down was swallowed, so its key-up (and auto-repeats) are swallowed too.
    static S_TAKEN: AtomicBool = AtomicBool::new(false);
    /// Win+Shift+S is taken over (the setting).
    static SNIP: AtomicBool = AtomicBool::new(false);
    /// Esc cancels the capture overlay (it is up).
    static ESCAPE: AtomicBool = AtomicBool::new(false);
    /// Set when an Esc key-down was swallowed, so its key-up is swallowed too.
    static ESC_TAKEN: AtomicBool = AtomicBool::new(false);
    const VK_ESCAPE: u32 = 0x1B;

    const WIN: u8 = 1;
    const SHIFT: u8 = 2;
    const CTRL: u8 = 4;
    const ALT: u8 = 8;
    /// Modifiers held, tracked from the events this hook sees. GetAsyncKeyState lags behind injected
    /// input (a Win+Shift+S sent by keyboard software arrives in one batch), so it cannot be used here.
    static MODS: AtomicU8 = AtomicU8::new(0);

    fn modifier(vk: u32) -> u8 {
        match vk {
            0x5B | 0x5C => WIN,
            0x10 | 0xA0 | 0xA1 => SHIFT,
            0x11 | 0xA2 | 0xA3 => CTRL,
            0x12 | 0xA4 | 0xA5 => ALT,
            _ => 0,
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

    fn cancel_overlay() {
        if let Some(app) = APP.get() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || flow::cancel_overlay(&handle));
        }
    }

    fn start_capture() {
        if let Some(app) = APP.get() {
            let handle = app.clone();
            // Hotkeys start captures from the main thread; do the same and return from the hook at once.
            let _ = app.run_on_main_thread(move || flow::begin_capture(&handle, Mode::Region, Origin::Hotkey));
        }
    }

    unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let key = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
            let msg = wparam as u32;
            let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            let bit = modifier(key.vkCode);
            if bit != 0 {
                if down {
                    MODS.fetch_or(bit, Ordering::SeqCst);
                } else {
                    MODS.fetch_and(!bit, Ordering::SeqCst);
                }
            }
            if key.vkCode == VK_ESCAPE {
                if down && ESCAPE.load(Ordering::SeqCst) {
                    ESC_TAKEN.store(true, Ordering::SeqCst);
                    cancel_overlay();
                    return 1;
                }
                if !down && ESC_TAKEN.swap(false, Ordering::SeqCst) {
                    return 1;
                }
            }
            if key.vkCode == VK_S && SNIP.load(Ordering::SeqCst) {
                if down {
                    if S_TAKEN.load(Ordering::SeqCst) {
                        return 1;
                    }
                    let mods = MODS.load(Ordering::SeqCst);
                    // Debug builds say why a Win+…+S was let through to Snipping Tool.
                    #[cfg(debug_assertions)]
                    if mods & WIN != 0 && mods != WIN | SHIFT {
                        eprintln!("mscreen: S with modifiers {mods:#06b} (ALT CTRL SHIFT WIN) let through, injected: {}", key.flags & 0x10 != 0);
                    }
                    if mods == WIN | SHIFT {
                        S_TAKEN.store(true, Ordering::SeqCst);
                        mask_win();
                        start_capture();
                        return 1;
                    }
                } else if S_TAKEN.swap(false, Ordering::SeqCst) {
                    return 1;
                }
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
    }

    pub fn set(app: &AppHandle, on: bool) {
        SNIP.store(on, Ordering::SeqCst);
        sync(app);
    }

    pub fn hold_escape(app: &AppHandle, on: bool) {
        ESCAPE.store(on, Ordering::SeqCst);
        if !on {
            ESC_TAKEN.store(false, Ordering::SeqCst);
        }
        sync(app);
    }

    /// Installs the hook while either key is wanted, removes it when neither is.
    fn sync(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let on = SNIP.load(Ordering::SeqCst) || ESCAPE.load(Ordering::SeqCst);
        let mut thread_id = THREAD.lock().unwrap_or_else(|e| e.into_inner());
        if on && *thread_id == 0 {
            let (tx, rx) = std::sync::mpsc::channel();
            thread::spawn(move || {
                let id = unsafe { GetCurrentThreadId() };
                let handle = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), std::ptr::null_mut(), 0) };
                let _ = tx.send(if handle.is_null() { 0 } else { id });
                if handle.is_null() {
                    eprintln!("mscreen: could not install the keyboard hook for Win+Shift+S and Esc");
                    return;
                }
                // A low-level hook is called on the thread that installed it, through this message loop.
                let mut msg: MSG = unsafe { std::mem::zeroed() };
                while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {}
                unsafe { UnhookWindowsHookEx(handle) };
            });
            *thread_id = rx.recv().unwrap_or(0);
        } else if !on && *thread_id != 0 {
            unsafe { PostThreadMessageW(*thread_id, WM_QUIT, 0, 0) };
            *thread_id = 0;
            S_TAKEN.store(false, Ordering::SeqCst);
            MODS.store(0, Ordering::SeqCst);
        }
    }
}

/// Takes Win+Shift+S over when `on`, gives it back otherwise. Safe to call repeatedly.
pub fn set(app: &AppHandle, on: bool) {
    #[cfg(windows)]
    imp::set(app, on);
    #[cfg(not(windows))]
    let _ = (app, on);
}

/// Esc cancels the capture overlay while `on`: from when the overlay shows until it hides.
pub fn hold_escape(app: &AppHandle, on: bool) {
    #[cfg(windows)]
    imp::hold_escape(app, on);
    #[cfg(not(windows))]
    let _ = (app, on);
}
