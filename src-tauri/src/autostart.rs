// The Windows startup entry (HKCU\...\Run\mscreen) holds the full path of the exe that switched it on, and was
// written only when the setting changed. So it went stale: after the app moved or was reinstalled elsewhere,
// or when the setting was switched on from a dev build, which loads its pages from the dev server and comes
// up blank at sign-in. Every launch now checks the entry against the running exe and puts it right.

use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

use crate::MINIMIZED_ARG;

#[derive(Debug, PartialEq)]
enum Action {
    None,
    /// Add the entry with the plugin, which also marks it enabled in Task Manager.
    Register,
    /// Point the existing entry at this exe, leaving Task Manager's on/off choice alone.
    Repoint,
    Remove,
}

/// A dev build cannot run without the dev server, so it never registers itself and clears an entry that
/// points at it.
fn plan(wanted: bool, dev: bool, entry: Option<&str>, exe: &str) -> Action {
    let ours = entry.is_some_and(|e| entry_exe(e).eq_ignore_ascii_case(exe));
    match (dev, wanted, entry) {
        (true, _, Some(_)) if ours => Action::Remove,
        (true, _, _) => Action::None,
        (false, true, None) => Action::Register,
        (false, true, Some(_)) if !ours => Action::Repoint,
        (false, false, Some(_)) => Action::Remove,
        _ => Action::None,
    }
}

/// The exe path of a Run command line: quoted, or unquoted up to the first space.
fn entry_exe(command: &str) -> &str {
    let command = command.trim();
    match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(rest),
        None => command.split_whitespace().next().unwrap_or(command),
    }
}

/// Brings the startup entry in line with the setting and the running exe. Called once at launch.
pub fn sync(app: &AppHandle, wanted: bool) {
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.display().to_string();
    let name = app.package_info().name.clone();
    let entry = imp::read(&name);
    let result = match plan(wanted, tauri::is_dev(), entry.as_deref(), &exe) {
        Action::None => Ok(()),
        Action::Register => app.autolaunch().enable().map_err(|e| e.to_string()),
        Action::Repoint => imp::write(&name, &format!("\"{exe}\" {MINIMIZED_ARG}")),
        Action::Remove => app.autolaunch().disable().map_err(|e| e.to_string()),
    };
    if let Err(e) = result {
        eprintln!("mscreen: could not update the startup entry: {e}");
    }
}

/// Applies a change of the setting from the settings panel.
pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if !on {
        return autolaunch.disable().map_err(|e| e.to_string());
    }
    if tauri::is_dev() {
        eprintln!("mscreen: a dev build does not add itself to startup; the installed app will on its next launch");
        return Ok(());
    }
    autolaunch.enable().map_err(|e| e.to_string())
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW};
    use windows::core::{HSTRING, w};

    const RUN_KEY: windows::core::PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");

    pub fn read(name: &str) -> Option<String> {
        let name = HSTRING::from(name);
        let mut size = 0u32;
        // SAFETY: the key and value names are NUL-terminated, and the buffer is as large as the size given.
        unsafe {
            if RegGetValueW(HKEY_CURRENT_USER, RUN_KEY, &name, RRF_RT_REG_SZ, None, None, Some(&mut size)) != ERROR_SUCCESS {
                return None;
            }
            let mut buf = vec![0u16; (size as usize).div_ceil(2)];
            if RegGetValueW(HKEY_CURRENT_USER, RUN_KEY, &name, RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut size))
                != ERROR_SUCCESS
            {
                return None;
            }
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..len]))
        }
    }

    pub fn write(name: &str, command: &str) -> Result<(), String> {
        let name = HSTRING::from(name);
        let data: Vec<u16> = command.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: the data is a NUL-terminated UTF-16 string, and the size given is its length in bytes.
        let status = unsafe {
            RegSetKeyValueW(HKEY_CURRENT_USER, RUN_KEY, &name, REG_SZ.0, Some(data.as_ptr().cast()), (data.len() * 2) as u32)
        };
        if status == ERROR_SUCCESS { Ok(()) } else { Err(format!("error {}", status.0)) }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn read(_name: &str) -> Option<String> {
        None
    }

    pub fn write(_name: &str, _command: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Users\me\AppData\Local\mscreen\mscreen.exe";
    const DEBUG: &str = r"D:\mscreen\src-tauri\target\debug\mscreen.exe";

    #[test]
    fn reads_the_exe_of_a_command_line() {
        assert_eq!(entry_exe(&format!("\"{EXE}\" --minimized")), EXE);
        assert_eq!(entry_exe(r"C:\app\mscreen.exe --minimized"), r"C:\app\mscreen.exe");
        assert_eq!(entry_exe(&format!("  \"{EXE}\"  ")), EXE);
    }

    #[test]
    fn installed_app_puts_a_stale_entry_right() {
        let stale = format!("\"{DEBUG}\" --minimized");
        assert_eq!(plan(true, false, Some(&stale), EXE), Action::Repoint);
        assert_eq!(plan(true, false, None, EXE), Action::Register);
        assert_eq!(plan(true, false, Some(&format!("\"{EXE}\" --minimized")), EXE), Action::None);
        assert_eq!(plan(true, false, Some(&format!("\"{}\" --minimized", EXE.to_uppercase())), EXE), Action::None);
    }

    #[test]
    fn installed_app_removes_the_entry_when_switched_off() {
        assert_eq!(plan(false, false, Some(&format!("\"{EXE}\" --minimized")), EXE), Action::Remove);
        assert_eq!(plan(false, false, None, EXE), Action::None);
    }

    #[test]
    fn dev_build_only_clears_its_own_entry() {
        assert_eq!(plan(true, true, Some(&format!("\"{DEBUG}\" --minimized")), DEBUG), Action::Remove);
        assert_eq!(plan(true, true, Some(&format!("\"{EXE}\" --minimized")), DEBUG), Action::None);
        assert_eq!(plan(true, true, None, DEBUG), Action::None);
    }
}
