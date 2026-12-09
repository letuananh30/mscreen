//! Ties child processes (FFmpeg) to mscreen's life. Without it a crash leaves FFmpeg running, and a
//! screen recording would go on, unseen, until the user logs off.

use std::process::Child;

#[cfg(windows)]
pub fn tie_to_app(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// The job's handle lives as long as the process; Windows closes it when mscreen ends, however it
    /// ends, and then kills every process in the job.
    static JOB: OnceLock<Option<isize>> = OnceLock::new();
    let job = JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .ok()?;
        Some(job.0 as isize)
    });
    if let Some(job) = job {
        unsafe {
            if let Err(e) = AssignProcessToJobObject(HANDLE(*job as *mut _), HANDLE(child.as_raw_handle())) {
                eprintln!("mscreen: FFmpeg is not tied to the app and may outlive a crash: {e}");
            }
        }
    }
}

#[cfg(not(windows))]
pub fn tie_to_app(_child: &Child) {}
