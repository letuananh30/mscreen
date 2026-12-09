//! Dragging library files out of the app. The shell builds the data object, as Explorer does, so the
//! drop target gets real files: a browser's upload box, a chat, a folder or another program.

use std::path::PathBuf;

#[cfg(windows)]
pub fn drag_files(hwnd: isize, files: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{OleInitialize, DROPEFFECT_COPY};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        BHID_DataObject, ILFree, IShellItemArray, SHCreateShellItemArrayFromIDLists, SHDoDragDrop, SHParseDisplayName,
    };

    fn err(what: impl std::fmt::Display) -> impl FnOnce(windows::core::Error) -> String {
        move |e| format!("{what}: {e}")
    }
    unsafe {
        // The main thread is a UI thread already; a second call only returns S_FALSE.
        let _ = OleInitialize(None);
        let mut pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(files.len());
        let result = (|| {
            for file in files {
                let wide: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None)
                    .map_err(err(format!("Could not find {}", file.display())))?;
                pidls.push(pidl);
            }
            let items: IShellItemArray = SHCreateShellItemArrayFromIDLists(&pidls).map_err(err("Could not list the files"))?;
            let data: IDataObject = items.BindToHandler(None, &BHID_DataObject).map_err(err("Could not prepare the files"))?;
            SHDoDragDrop(Some(HWND(hwnd as *mut _)), &data, None, DROPEFFECT_COPY).map_err(err("The drag did not start"))?;
            Ok(())
        })();
        for pidl in pidls {
            ILFree(Some(pidl));
        }
        result
    }
}

#[cfg(not(windows))]
pub fn drag_files(_hwnd: isize, _files: &[PathBuf]) -> Result<(), String> {
    Err("Dragging files out is only supported on Windows".into())
}
