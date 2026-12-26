import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** The fixed picker command has no browser or repository inputs. */
export async function pickProject(): Promise<string | undefined> {
  const windows = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const command = windows ? 'powershell.exe' : mac ? '/usr/bin/osascript' : 'zenity';
  const args = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.FolderBrowserDialog; $picker.ShowNewFolderButton=$false; if ($picker.ShowDialog() -eq 'OK') { [Console]::Write($picker.SelectedPath) }",
      ]
    : mac
      ? ['-e', 'POSIX path of (choose folder)']
      : ['--file-selection', '--directory'];
  const { stdout } = await promisify(execFile)(command, args, { windowsHide: true, timeout: 120000, maxBuffer: 8192 }).catch((error: NodeJS.ErrnoException & { stderr?: string }) => {
    if ((mac && error.stderr?.includes('(-128)')) || (!windows && !mac && Number(error.code) === 1)) return { stdout: '' };
    throw Error('PICKER_UNAVAILABLE');
  });
  return stdout.replace(/\r?\n$/u, '') || undefined;
}
