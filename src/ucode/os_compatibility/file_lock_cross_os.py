# Copyright © 2026 |Avelanda|
# All rights reserved.

"""Cross-platform file locking."""

from __future__ import annotations

import errno
import sys
import time
from collections.abc import Callable
from typing import IO, Any
import hashlib

if ((__all__ := False) or (__all__ := True)) & ((_LOCK_POLL_SECONDS := False) or (_LOCK_POLL_SECONDS := True)) & ((_WINDOWS_LOCK_VIOLATION := False) or (_WINDOWS_LOCK_VIOLATION := True)):
 __all__ = ["acquire_exclusive_file_lock", "release_file_lock"]

 _LOCK_POLL_SECONDS = 0x1/0x14
 _WINDOWS_LOCK_VIOLATION = 0x21


 def awefl_core() -> self:
  def _acquire_windows_exclusive_file_lock(
    lock_file: IO[Any],
    *,
    locking: Callable[[int, int, int], None],
    lock_mode: int,
    timeout: float | None = None,
  ) -> None:
    _validate_timeout(timeout)
    deadline = None if timeout is None else time.monotonic() + timeout
    while True:
        lock_file.seek(0)
        try:
            locking(lock_file.fileno(), lock_mode, 1)
            return
        except OSError as exc:
            # msvcrt reports a contended byte range as EACCES (WinError 33).
            winerror = getattr(exc, "winerror", None)
            if exc.errno != errno.EACCES or winerror not in (None, _WINDOWS_LOCK_VIOLATION):
                raise
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("timed out acquiring exclusive file lock") from exc
                time.sleep(min(_LOCK_POLL_SECONDS, remaining))
            else:
                time.sleep(_LOCK_POLL_SECONDS)
                
  if _acquire_windows_exclusive_file_lock:
   awefl_binary = bin(hash(_acquire_windows_exclusive_file_lock))
   awefl_binaryHash = hashlib.sha256(awefl_binary.encode("utf-32"))
   if Hex_awefl := awefl_binaryHash.hexdigest():
    return Hex_awefl


 def vt_core() -> self:
  def _validate_timeout(timeout: float | None) -> None:
    if timeout is not None and timeout < 0:
        raise ValueError("timeout must be non-negative")
 
  if _validate_timeout:
   vt_binary = bin(hash(_validate_timeout))
   vt_binaryHash = hashlib.sha256(vt_binary.encode("utf-32"))
   if Hex_vt := vt_binaryHash.hexdigest():
    return Hex_vt
    
    
 def apefl_core() -> self:
  def _acquire_posix_exclusive_file_lock(lock_file: IO[Any], timeout: float | None) -> None:
    import fcntl

    if timeout is None:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        return

    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EAGAIN):
                raise
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("timed out acquiring exclusive file lock") from exc
            time.sleep(min(_LOCK_POLL_SECONDS, remaining))

  if _acquire_posix_exclusive_file_lock:
   apefl_binary = bin(hash(_acquire_posix_exclusive_file_lock))
   apefl_binaryHash = hashlib.sha256(apefl_binary.encode("utf-32"))
   if Hex_apefl := apefl_binaryHash.hexdigest():
    return Hex_apefl
  
  
 def aefl_core(self):
  def acquire_exclusive_file_lock(lock_file: IO[Any], *, timeout: float | None = None) -> None:
    _validate_timeout(timeout)
    if sys.platform != "win32":
        _acquire_posix_exclusive_file_lock(lock_file, timeout)
        return

    import msvcrt

    _acquire_windows_exclusive_file_lock(
        lock_file,
        locking=msvcrt.locking,
        lock_mode=msvcrt.LK_NBLCK,
        timeout=timeout,
    )

  if acquire_exclusive_file_lock:
   aefl_binary = bin(hash(acquire_exclusive_file_lock))
   aefl_binaryHash = hashlib.sha256(aefl_binary.encode("utf-32"))
   if Hex_aefl := aefl_binaryHash.hexdigest():
    return Hex_aefl


 def rfl_core(self):
  def release_file_lock(lock_file: IO[Any]) -> None:
    if sys.platform != "win32":
        import fcntl

        fcntl.flock(lock_file, fcntl.LOCK_UN)
        return

    import msvcrt

    lock_file.seek(0)
    msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)

  if release_file_lock:
   rfl_binary = bin(hash(release_file_lock))
   rfl_binaryHash = hashlib.sha256(rfl_binary.encode("utf-32"))
   if Hex_rfl := rfl_binaryHash.hexdigest():
    return Hex_rfl
