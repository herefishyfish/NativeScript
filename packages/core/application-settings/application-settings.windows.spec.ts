import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const UNPACKAGED_STORE_KEY = '__nsWindowsApplicationSettingsStore';

function makeCompletedOp<T>(result: T) {
	return {
		Status: 1,
		GetResults: () => result,
	};
}

function makeErrorOp(code: number) {
	return {
		Status: 3,
		ErrorCode: { Value: code },
		GetResults: () => {
			throw new Error(`Unexpected GetResults on error op 0x${(code >>> 0).toString(16)}`);
		},
	};
}

function createUnpackagedHarness(options?: { initialFiles?: Record<string, string>; initialFolders?: string[]; localAppData?: () => string; readError?: () => number | null; folderError?: (path: string) => number | null }) {
	const files = new Map<string, string>(Object.entries(options?.initialFiles ?? {}));
	const folders = new Set<string>(options?.initialFolders ?? ['C:\\Users\\Dev\\AppData\\Local']);
	const ops: string[] = [];
	const createdTmpNames: string[] = [];
	const probedFolders: string[] = [];

	function makeFolder(dirPath: string) {
		return {
			Path: dirPath,
			CreateFolderAsync: (name: string) => {
				const full = `${dirPath}\\${name}`;
				folders.add(full);
				ops.push(`mkdir:${full}`);
				return makeCompletedOp(makeFolder(full));
			},
			CreateFileAsync: (name: string) => {
				const full = `${dirPath}\\${name}`;
				createdTmpNames.push(name);
				ops.push(`create:${full}`);
				const fileObj = {
					Path: full,
					RenameAsync: (newName: string, collision: number) => {
						const dest = `${dirPath}\\${newName}`;
						ops.push(`rename:${full}->${dest}:${collision}`);
						const content = files.get(full) ?? '';
						files.delete(full);
						files.set(dest, content);
						return makeCompletedOp(undefined);
					},
					DeleteAsync: () => {
						files.delete(full);
						ops.push(`delete:${full}`);
						return makeCompletedOp(undefined);
					},
				};
				files.set(full, '');
				return makeCompletedOp(fileObj);
			},
		};
	}

	const noPackageErr = Object.assign(new Error('APPMODEL_ERROR_NO_PACKAGE (0x80073D54)'), { hresult: 0x80073d54 });

	(globalThis as any).Windows = {
		System: {
			Diagnostics: {
				ProcessDiagnosticInfo: {
					GetForCurrentProcess: () => ({ ExecutableFileName: 'Dyad.EXE' }),
				},
			},
		},
		Storage: {
			ApplicationData: {
				get Current() {
					throw noPackageErr;
				},
			},
			UserDataPaths: {
				GetDefault: () => ({ LocalAppData: options?.localAppData ? options.localAppData() : 'C:\\Users\\Dev\\AppData\\Local' }),
			},
			CreationCollisionOption: { OpenIfExists: 3, ReplaceExisting: 1 },
			NameCollisionOption: { ReplaceExisting: 1 },
			StorageDeleteOption: { PermanentDelete: 1 },
			StorageFolder: {
				GetFolderFromPathAsync: (path: string) => {
					probedFolders.push(path);
					const forcedErr = options?.folderError?.(path);
					if (forcedErr != null) {
						return makeErrorOp(forcedErr);
					}
					return folders.has(path) ? makeCompletedOp(makeFolder(path)) : makeErrorOp(0x80070002);
				},
			},
			FileIO: {
				WriteTextAsync: (file: { Path: string }, content: string) => {
					ops.push(`write:${file.Path}`);
					files.set(file.Path, content);
					return makeCompletedOp(undefined);
				},
			},
			PathIO: {
				ReadTextAsync: (path: string) => {
					const forcedErr = options?.readError?.();
					if (forcedErr != null) {
						return makeErrorOp(forcedErr);
					}
					return files.has(path) ? makeCompletedOp(files.get(path)) : makeErrorOp(0x80070002);
				},
			},
		},
	};

	return { files, folders, ops, createdTmpNames, probedFolders };
}

describe('application-settings (Windows)', () => {
	const originalWindows = (globalThis as any).Windows;

	beforeEach(() => {
		vi.resetModules();
		delete (globalThis as any)[UNPACKAGED_STORE_KEY];
	});

	afterEach(() => {
		if (originalWindows === undefined) {
			delete (globalThis as any).Windows;
		} else {
			(globalThis as any).Windows = originalWindows;
		}
		delete (globalThis as any)[UNPACKAGED_STORE_KEY];
		vi.restoreAllMocks();
	});

	it('uses packaged ApplicationData.Current.LocalSettings when available', async () => {
		const backing = new Map<string, any>();
		(globalThis as any).Windows = {
			Storage: {
				ApplicationData: {
					Current: {
						LocalSettings: {
							Values: {
								HasKey: (k: string) => backing.has(k),
								Lookup: (k: string) => backing.get(k),
								Insert: (k: string, v: any) => backing.set(k, v),
								Remove: (k: string) => {
									if (!backing.has(k)) throw new Error('E_BOUNDS');
									backing.delete(k);
								},
								Clear: () => backing.clear(),
								First: () => {
									const entries = Array.from(backing.entries());
									let idx = 0;
									return {
										get HasCurrent() {
											return idx < entries.length;
										},
										get Current() {
											return { Key: entries[idx][0], Value: entries[idx][1] };
										},
										MoveNext() {
											idx++;
											return idx < entries.length;
										},
									};
								},
							},
						},
					},
				},
			},
		};

		const settings = await import('./index.windows');
		settings.setString('theme', 'dark');
		settings.setNumber('volume', 0.75);
		settings.setBoolean('muted', false);

		expect(settings.hasKey('theme')).toBe(true);
		expect(settings.getString('theme')).toBe('dark');
		expect(settings.getNumber('volume')).toBe(0.75);
		expect(settings.getBoolean('muted', true)).toBe(false);
		expect(settings.getAllKeys().sort()).toEqual(['muted', 'theme', 'volume']);
		expect(settings.flush()).toBe(true);

		settings.remove('volume');
		expect(settings.hasKey('volume')).toBe(false);
		settings.remove('missing');
		settings.clear();
		expect(settings.getAllKeys()).toEqual([]);
	});

	it('does not latch unpackaged fallback on transient E_FAIL in packaged apps', async () => {
		let failOnce = true;
		const backing = new Map<string, any>();
		(globalThis as any).Windows = {
			Storage: {
				ApplicationData: {
					get Current() {
						if (failOnce) {
							failOnce = false;
							throw Object.assign(new Error('E_FAIL (0x80004005)'), { hresult: 0x80004005 });
						}
						return {
							LocalSettings: {
								Values: {
									HasKey: (k: string) => backing.has(k),
									Lookup: (k: string) => backing.get(k),
									Insert: (k: string, v: any) => backing.set(k, v),
								},
							},
						};
					},
				},
			},
		};

		const settings = await import('./index.windows');
		expect(() => settings.getString('k')).toThrow(/E_FAIL/);

		// Next call still uses packaged LocalSettings rather than a latched fallback.
		settings.setString('k', 'packaged-value');
		expect(backing.get('k')).toBe('packaged-value');
		expect(settings.getString('k')).toBe('packaged-value');
	});

	it('persists unpackaged settings atomically with unique temp names, write-before-rename ordering, and reload parity', async () => {
		const { files, ops, createdTmpNames } = createUnpackagedHarness();
		const expectedDir = 'C:\\Users\\Dev\\AppData\\Local\\Dyad';
		const expectedFile = `${expectedDir}\\application-settings.json`;

		const settings = await import('./index.windows');
		expect(settings.hasKey('theme')).toBe(false);
		expect(settings.getString('theme', 'system')).toBe('system');
		expect(settings.getNumber('count', 42)).toBe(42);
		expect(settings.getBoolean('enabled', true)).toBe(true);

		settings.setString('theme', 'dark');
		const firstTmp = `${expectedDir}\\${createdTmpNames[0]}`;
		expect(ops.indexOf(`create:${firstTmp}`)).toBeGreaterThanOrEqual(0);
		expect(ops.indexOf(`write:${firstTmp}`)).toBeGreaterThan(ops.indexOf(`create:${firstTmp}`));
		expect(ops.indexOf(`rename:${firstTmp}->${expectedFile}:1`)).toBeGreaterThan(ops.indexOf(`write:${firstTmp}`));
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ theme: 'dark' });

		settings.setNumber('count', 0);
		settings.setBoolean('enabled', false);
		expect(createdTmpNames.length).toBe(3);
		expect(new Set(createdTmpNames).size).toBe(3);
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ theme: 'dark', count: 0, enabled: false });

		// Removing a missing key must not trigger a redundant disk write.
		const opsBeforeMissingRemove = ops.length;
		settings.remove('does-not-exist');
		expect(ops.length).toBe(opsBeforeMissingRemove);

		// Simulate cold restart (clear globalThis store too) and reload from disk.
		delete (globalThis as any)[UNPACKAGED_STORE_KEY];
		vi.resetModules();
		const reloaded = await import('./index.windows');
		expect(reloaded.getString('theme')).toBe('dark');
		expect(reloaded.getNumber('count', 99)).toBe(0);
		expect(reloaded.getBoolean('enabled', true)).toBe(false);

		reloaded.remove('count');
		expect(reloaded.hasKey('count')).toBe(false);
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ theme: 'dark', enabled: false });

		reloaded.clear();
		expect(reloaded.getAllKeys()).toEqual([]);
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({});
	});

	it('shares unpackaged store across dual ESM realms via globalThis', async () => {
		createUnpackagedHarness();
		const realmA = await import('./index.windows');
		realmA.setString('shared', 'from-A');

		vi.resetModules();
		const realmB = await import('./index.windows');
		expect(realmB.getString('shared')).toBe('from-A');
		realmB.setBoolean('flag', true);
		expect(realmA.getBoolean('flag')).toBe(true);
	});

	it('does not overwrite existing settings file on sharing violation and merges once lock clears', async () => {
		const expectedFile = 'C:\\Users\\Dev\\AppData\\Local\\Dyad\\application-settings.json';
		let locked = true;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { files } = createUnpackagedHarness({
			initialFiles: { [expectedFile]: JSON.stringify({ existing: 'keep-me' }) },
			initialFolders: ['C:\\Users\\Dev\\AppData\\Local', 'C:\\Users\\Dev\\AppData\\Local\\Dyad'],
			readError: () => (locked ? 0x80070020 : null),
		});

		const settings = await import('./index.windows');
		settings.setString('newKey', 'v1');

		// File on disk must remain untouched while read is blocked by ERROR_SHARING_VIOLATION.
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ existing: 'keep-me' });
		expect(settings.flush()).toBe(false);
		expect(warn).toHaveBeenCalled();

		// Once lock clears, flush merges disk keys and persists without losing 'existing'.
		locked = false;
		expect(settings.flush()).toBe(true);
		expect(settings.getString('existing')).toBe('keep-me');
		expect(settings.getString('newKey')).toBe('v1');
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ existing: 'keep-me', newKey: 'v1' });
	});

	it('does not recurse to drive root in ensureFolder on E_ACCESSDENIED', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { probedFolders } = createUnpackagedHarness({
			folderError: () => 0x80070005,
		});

		const settings = await import('./index.windows');
		settings.setString('k', 'v');

		expect(probedFolders).toEqual(['C:\\Users\\Dev\\AppData\\Local\\Dyad']);
		expect(settings.flush()).toBe(false);
		expect(warn).toHaveBeenCalled();
	});

	it('retries unpackaged directory lookup if initially empty', async () => {
		let localAppData = '';
		const expectedFile = 'C:\\Users\\Dev\\AppData\\Local\\Dyad\\application-settings.json';
		const { files } = createUnpackagedHarness({
			localAppData: () => localAppData,
		});

		const settings = await import('./index.windows');
		settings.setString('early', 'mem');
		expect(settings.flush()).toBe(false);

		localAppData = 'C:\\Users\\Dev\\AppData\\Local';
		expect(settings.flush()).toBe(true);
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ early: 'mem' });
	});

	it('rejects non-finite numbers in setNumber so flush never drops values on reload', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { files } = createUnpackagedHarness();
		const expectedFile = 'C:\\Users\\Dev\\AppData\\Local\\Dyad\\application-settings.json';

		const settings = await import('./index.windows');
		settings.setNumber('nanKey', Number.NaN);
		settings.setNumber('infKey', Number.POSITIVE_INFINITY);
		settings.setNumber('negInfKey', Number.NEGATIVE_INFINITY);
		settings.setNumber('validKey', 3.5);

		expect(settings.hasKey('nanKey')).toBe(false);
		expect(settings.hasKey('infKey')).toBe(false);
		expect(settings.hasKey('negInfKey')).toBe(false);
		expect(settings.getNumber('validKey')).toBe(3.5);
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ validKey: 3.5 });
		expect(error).toHaveBeenCalledTimes(3);
	});

	it('recovers from corrupt JSON SyntaxError cleanly', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const expectedFile = 'C:\\Users\\Dev\\AppData\\Local\\Dyad\\application-settings.json';
		const { files } = createUnpackagedHarness({
			initialFiles: { [expectedFile]: '{invalid json' },
			initialFolders: ['C:\\Users\\Dev\\AppData\\Local', 'C:\\Users\\Dev\\AppData\\Local\\Dyad'],
		});

		const settings = await import('./index.windows');
		expect(settings.getAllKeys()).toEqual([]);
		expect(warn).toHaveBeenCalled();

		settings.setString('k', 'v');
		expect(JSON.parse(files.get(expectedFile)!)).toEqual({ k: 'v' });
	});
});
