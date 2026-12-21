//! Windows x64 process ownership for Orbit's probes and installers.
//! Create suspended so descendants cannot escape between spawn and assignment.
use std::{
    io,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        process::{ChildExt, CommandExt},
    },
    process::{Child, Command},
    ptr::null_mut,
};

// winnt.h: JOBOBJECT_EXTENDED_LIMIT_INFORMATION and BASIC_ACCOUNTING_INFORMATION.
#[repr(C)]
#[derive(Default)]
struct Limits {
    time: [i64; 2],
    flags: u32,
    working_set: [usize; 2],
    process_limit: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
    io: [u64; 6],
    memory: [usize; 4],
}
#[repr(C)]
#[derive(Default)]
struct Accounting {
    time: [i64; 4],
    faults: u32,
    total: u32,
    active: u32,
    terminated: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: RawHandle, name: *const u16) -> RawHandle;
    fn SetInformationJobObject(job: RawHandle, class: i32, info: *const Limits, len: u32) -> i32;
    fn QueryInformationJobObject(
        job: RawHandle,
        class: i32,
        info: *mut Accounting,
        len: u32,
        written: *mut u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
    fn TerminateJobObject(job: RawHandle, code: u32) -> i32;
    fn ResumeThread(thread: RawHandle) -> u32;
}

pub struct Job(OwnedHandle);
impl Job {
    pub fn spawn(cmd: &mut Command) -> io::Result<(Self, Child)> {
        // SAFETY: unnamed, non-inherited handle owned exactly once, with valid
        // structure sizes for the specified SDK information classes.
        let handle = unsafe { CreateJobObjectW(null_mut(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        let limits = Limits {
            flags: 0x2000,
            ..Default::default()
        }; // KILL_ON_JOB_CLOSE
        if unsafe { SetInformationJobObject(handle, 9, &limits, size_of::<Limits>() as u32) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // CREATE_NO_WINDOW | CREATE_SUSPENDED
        let mut child = cmd.creation_flags(0x08000000 | 0x4).spawn()?;
        // SAFETY: child and its primary thread remain owned until after resume.
        if unsafe { AssignProcessToJobObject(handle, child.as_raw_handle()) } == 0 {
            let err = io::Error::last_os_error();
            child.kill()?;
            return Err(err);
        }
        if unsafe { ResumeThread(child.main_thread_handle().as_raw_handle()) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok((job, child))
    }

    pub fn active(&self) -> io::Result<u32> {
        let mut info = Accounting::default();
        // SAFETY: writable SDK buffer, valid job borrowed for this call.
        if unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                1,
                &mut info,
                size_of::<Accounting>() as u32,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(info.active)
    }

    pub fn stop(&self) -> io::Result<()> {
        // SAFETY: only this invocation's private job is terminated.
        if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}
