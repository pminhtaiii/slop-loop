/** Verify the kernel's name for the open file, independently of pathname lookups. */
import { readlink, type FileHandle } from 'node:fs/promises';
import { toNamespacedPath } from 'node:path';
import type { BigIntStats } from 'node:fs';

function requireSafe(condition: boolean): asserts condition {
  if (!condition) throw Error('PROJECT_UNAVAILABLE');
}

async function windowsReader() {
  const { load } = await import('koffi');
  const kernel = load('kernel32.dll');
  const open = kernel.func('intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void*, uint32_t, uint32_t, void*)');
  const finalPath = kernel.func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t, void*, uint32_t, uint32_t)');
  const metadata = kernel.func('int __stdcall GetFileInformationByHandle(intptr_t, void*)');
  const read = kernel.func('int __stdcall ReadFile(intptr_t, void*, uint32_t, void*, void*)');
  const close = kernel.func('int __stdcall CloseHandle(intptr_t)');
  return (file: string, info: BigIntStats, buffer: Buffer) => {
    const path = toNamespacedPath(file);
    // GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT
    const handle: number | bigint = open(path, 0x80000000, 1, null, 3, 0x00200000, null);
    requireSafe(handle !== -1 && handle !== -1n);
    try {
      const name = Buffer.alloc(65536);
      const check = () => {
        const length: number = finalPath(handle, name, name.length / 2, 0);
        requireSafe(length > 0 && length < name.length / 2 && name.toString('utf16le', 0, length * 2) === path);
        // BY_HANDLE_FILE_INFORMATION reports the file index as high and low DWORDs.
        const data = Buffer.alloc(52);
        requireSafe(metadata(handle, data) !== 0);
        const id = (BigInt(data.readUInt32LE(44)) << 32n) | BigInt(data.readUInt32LE(48));
        requireSafe(!(data.readUInt32LE(0) & 0x410) && data.readUInt32LE(40) === 1 && info.dev === BigInt(data.readUInt32LE(28)) && id !== 0n && info.ino === id);
      };
      check();
      const count = Buffer.alloc(4);
      requireSafe(read(handle, buffer, buffer.length, count, null) !== 0);
      check();
      return count.readUInt32LE();
    } finally {
      close(handle);
    }
  };
}

let windows: ReturnType<typeof windowsReader> | undefined;

export async function anchoredRead(fd: FileHandle, file: string, info: BigIntStats, buffer: Buffer): Promise<number> {
  // Node's CRT descriptor isn't portable across Windows runtimes. Read through
  // a native handle bound to the same file identity as the checked descriptor.
  if (process.platform === 'win32') {
    windows ??= windowsReader();
    return (await windows)(file, info, buffer);
  }
  const check = async () => {
    if (process.platform === 'linux') return requireSafe((await readlink('/proc/self/fd/' + fd.fd)) === file);
    if (process.platform === 'darwin') {
      const { load } = await import('koffi');
      const fcntl = load(null).func('int fcntl(int, int, ...)');
      const name = Buffer.alloc(1024);
      requireSafe(fcntl(fd.fd, 50, 'void*', name) === 0 && name.toString('utf8', 0, name.indexOf(0)) === file);
      return;
    }
    throw Error('PROJECT_UNAVAILABLE');
  };
  await check();
  const { bytesRead } = await fd.read(buffer);
  await check();
  return bytesRead;
}
