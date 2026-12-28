import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileSystemAccess, awaitSync, getUnpackagedLocalFolderPath, toStoragePath } from './file-system-access.windows';

describe('FileSystemAccess (Windows) unpackaged paths and helpers', () => {
	const originalWindows = (globalThis as any).Windows;
	const originalDirname = (global as any).__dirname;

	afterEach(() => {
		if (originalWindows === undefined) {
			delete (globalThis as any).Windows;
		} else {
			(globalThis as any).Windows = originalWindows;
		}
		(global as any).__dirname = originalDirname;
		vi.restoreAllMocks();
	});

	it('returns Package.Current.InstalledLocation.Path when packaged', () => {
		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					Current: {
						InstalledLocation: { Path: 'C:\\Program Files\\WindowsApps\\MyApp_1.0.0' },
					},
				},
			},
		};

		const fsAccess = new FileSystemAccess();
		expect(fsAccess.getLogicalRootPath()).toBe('C:\\Program Files\\WindowsApps\\MyApp_1.0.0');
	});

	it('strips repeated trailing slashes and returns parent directory for \\app when unpackaged', () => {
		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					get Current() {
						throw new Error('APPMODEL_ERROR_NO_PACKAGE');
					},
				},
			},
		};

		const fsAccess = new FileSystemAccess();

		(global as any).__dirname = 'D:\\apps\\dyad\\bin\\app';
		expect(fsAccess.getLogicalRootPath()).toBe('D:\\apps\\dyad\\bin');

		(global as any).__dirname = 'D:/apps/dyad/bin/App///';
		expect(fsAccess.getLogicalRootPath()).toBe('D:\\apps\\dyad\\bin');

		(global as any).__dirname = 'D:\\apps\\dyad\\bin\\app\\\\\\';
		expect(fsAccess.getLogicalRootPath()).toBe('D:\\apps\\dyad\\bin');

		(global as any).__dirname = 'C:\\app\\\\';
		expect(fsAccess.getLogicalRootPath()).toBe('C:\\');

		(global as any).__dirname = 'D:/apps/dyad/bin///';
		expect(fsAccess.getLogicalRootPath()).toBe('D:\\apps\\dyad\\bin');

		expect(toStoragePath('C:///')).toBe('C:\\');

		vi.spyOn(fsAccess, 'getCurrentAppPath').mockReturnValueOnce('');
		expect(fsAccess.getLogicalRootPath()).toBe('');
	});

	it('resolves getUnpackagedLocalFolderPath without trailing slashes', () => {
		(globalThis as any).Windows = {
			System: {
				Diagnostics: {
					ProcessDiagnosticInfo: {
						GetForCurrentProcess: () => ({ ExecutableFileName: 'Dyad.EXE' }),
					},
				},
			},
			Storage: {
				UserDataPaths: {
					GetDefault: () => ({ LocalAppData: 'C:\\Users\\Dev\\AppData\\Local\\\\' }),
				},
			},
		};

		expect(getUnpackagedLocalFolderPath()).toBe('C:\\Users\\Dev\\AppData\\Local\\Dyad');
	});

	it('cancels timed-out WinRT operations in awaitSync', () => {
		let now = 1000;
		vi.spyOn(Date, 'now').mockImplementation(() => {
			const current = now;
			now += 40000;
			return current;
		});

		const cancel = vi.fn();
		const stuckOp = { Status: 0, Cancel: cancel };

		expect(() => awaitSync(stuckOp)).toThrow(/did not complete/);
		expect(cancel).toHaveBeenCalledTimes(1);
	});
});
