import * as Common from './application-settings-common';
import { awaitSync, getFileName, getParentPath, getUnpackagedLocalFolderPath, toStoragePath } from '../file-system/file-system-access.windows';

type SettingValue = string | number | boolean;

interface SettingsBackend {
	hasKey(key: string): boolean;
	getValue(key: string, defaultValue: any): any;
	setValue(key: string, value: SettingValue): void;
	remove(key: string): void;
	clear(): void;
	flush(): boolean;
	getAllKeys(): string[];
}

interface UnpackagedStoreState {
	loaded: boolean;
	loadFailed: boolean;
	dir: string;
	values: Map<string, SettingValue>;
	deleted: Set<string>;
	cleared: boolean;
}

const SETTINGS_FILE_NAME = 'application-settings.json';
const UNPACKAGED_STORE_KEY = '__nsWindowsApplicationSettingsStore';
const HRESULT_NO_PACKAGE = 0x80073d54;
const HRESULT_FILE_NOT_FOUND = 0x80070002;
const HRESULT_PATH_NOT_FOUND = 0x80070003;

let _backend: SettingsBackend | null = null;
let _tmpCounter = 0;

function getErrorHResult(err: any): number | null {
	const raw = err?.hresult ?? err?.number ?? err?.code ?? err?.ErrorCode?.Value ?? err?.ErrorCode;
	if (typeof raw === 'number' && !Number.isNaN(raw)) {
		return raw >>> 0;
	}
	const match = /0x([0-9a-f]{8})/i.exec(String(err?.message ?? err ?? ''));
	return match ? parseInt(match[1], 16) >>> 0 : null;
}

function isNoPackageError(err: any): boolean {
	if (getErrorHResult(err) === HRESULT_NO_PACKAGE) {
		return true;
	}
	return /APPMODEL_ERROR_NO_PACKAGE|no package identity/i.test(String(err?.message ?? err ?? ''));
}

function isNotFoundError(err: any): boolean {
	const hr = getErrorHResult(err);
	return hr === HRESULT_FILE_NOT_FOUND || hr === HRESULT_PATH_NOT_FOUND;
}

function nextTempFileName(): string {
	_tmpCounter = (_tmpCounter + 1) >>> 0;
	const rand = Math.floor(Math.random() * 0x100000000).toString(36);
	return `application-settings.${Date.now()}.${_tmpCounter}.${rand}.tmp`;
}

function ensureFolder(dirPath: string): any {
	const target = toStoragePath(dirPath);
	try {
		return awaitSync(Windows.Storage.StorageFolder.GetFolderFromPathAsync(target));
	} catch (err) {
		if (!isNotFoundError(err)) {
			throw err;
		}
		const parent = getParentPath(target);
		if (!parent || parent === target) {
			throw err;
		}
		const parentFolder = ensureFolder(parent);
		return awaitSync(parentFolder.CreateFolderAsync(getFileName(target), Windows.Storage.CreationCollisionOption.OpenIfExists));
	}
}

function getSharedUnpackagedState(): UnpackagedStoreState {
	const g = globalThis as Record<string, unknown>;
	let state = g[UNPACKAGED_STORE_KEY] as UnpackagedStoreState | undefined;
	if (!state) {
		state = {
			loaded: false,
			loadFailed: false,
			dir: '',
			values: new Map<string, SettingValue>(),
			deleted: new Set<string>(),
			cleared: false,
		};
		g[UNPACKAGED_STORE_KEY] = state;
	}
	return state;
}

function ensureLoaded(state: UnpackagedStoreState): void {
	if (!state.dir) {
		state.dir = getUnpackagedLocalFolderPath();
	}
	if (state.loaded || !state.dir) {
		return;
	}

	let text: string;
	try {
		text = awaitSync<string>(Windows.Storage.PathIO.ReadTextAsync(`${state.dir}\\${SETTINGS_FILE_NAME}`));
	} catch (err) {
		if (isNotFoundError(err)) {
			state.loaded = true;
			state.loadFailed = false;
			state.deleted.clear();
			state.cleared = false;
			return;
		}
		// Never treat access-denied or sharing violations as an empty store, or the next
		// write would clobber the user's persisted settings.
		state.loadFailed = true;
		if (__DEV__) {
			console.warn('[application-settings] Failed to read unpackaged settings file:', err);
		}
		return;
	}

	if (text) {
		try {
			const parsed = JSON.parse(text);
			if (!state.cleared && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				for (const key of Object.keys(parsed)) {
					if (state.values.has(key) || state.deleted.has(key)) {
						continue;
					}
					const val = parsed[key];
					if (typeof val === 'string' || typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
						state.values.set(key, val);
					}
				}
			}
		} catch (err) {
			if (err instanceof SyntaxError) {
				if (__DEV__) {
					console.warn('[application-settings] Ignoring corrupt JSON in unpackaged settings file:', err);
				}
			} else {
				state.loadFailed = true;
				if (__DEV__) {
					console.warn('[application-settings] Failed to parse unpackaged settings file:', err);
				}
				return;
			}
		}
	}

	state.loaded = true;
	state.loadFailed = false;
	state.deleted.clear();
	state.cleared = false;
}

function persistUnpackagedState(state: UnpackagedStoreState): boolean {
	ensureLoaded(state);
	if (!state.dir || !state.loaded || state.loadFailed) {
		return false;
	}

	let tmpFile: any = null;
	try {
		const obj: Record<string, SettingValue> = Object.create(null);
		for (const [k, v] of state.values.entries()) {
			Object.defineProperty(obj, k, { value: v, enumerable: true });
		}
		const json = JSON.stringify(obj);
		const folder = ensureFolder(state.dir);
		tmpFile = awaitSync(folder.CreateFileAsync(nextTempFileName(), Windows.Storage.CreationCollisionOption.ReplaceExisting));
		awaitSync(Windows.Storage.FileIO.WriteTextAsync(tmpFile, json));
		awaitSync(tmpFile.RenameAsync(SETTINGS_FILE_NAME, Windows.Storage.NameCollisionOption.ReplaceExisting));
		return true;
	} catch (err) {
		if (tmpFile) {
			try {
				awaitSync(tmpFile.DeleteAsync(Windows.Storage.StorageDeleteOption.PermanentDelete));
			} catch {
				// Best-effort cleanup of temp file.
			}
		}
		if (__DEV__) {
			console.warn('[application-settings] Failed to persist unpackaged settings file:', err);
		}
		return false;
	}
}

// LocalSettings.Values is an IPropertySet: read and write through its IMap members.
function createPackagedBackend(): SettingsBackend {
	const values = () => Windows.Storage.ApplicationData.Current.LocalSettings.Values;
	return {
		hasKey: (key) => values().HasKey(key),
		getValue: (key, defaultValue) => {
			const settings = values();
			return settings.HasKey(key) ? settings.Lookup(key) : defaultValue;
		},
		setValue: (key, value) => {
			values().Insert(key, value);
		},
		remove: (key) => {
			const settings = values();
			// Remove throws E_BOUNDS for a missing key.
			if (settings.HasKey(key)) {
				settings.Remove(key);
			}
		},
		clear: () => {
			values().Clear();
		},
		flush: () => true,
		getAllKeys: () => {
			const iterator = values().First();
			const ret: string[] = [];
			while (iterator && iterator.HasCurrent) {
				ret.push(iterator.Current.Key);
				iterator.MoveNext();
			}
			return ret;
		},
	};
}

function createUnpackagedBackend(): SettingsBackend {
	const state = getSharedUnpackagedState();
	return {
		hasKey: (key) => {
			ensureLoaded(state);
			return state.values.has(key);
		},
		getValue: (key, defaultValue) => {
			ensureLoaded(state);
			return state.values.has(key) ? state.values.get(key) : defaultValue;
		},
		setValue: (key, value) => {
			ensureLoaded(state);
			state.values.set(key, value);
			if (!state.loaded) {
				state.deleted.delete(key);
			}
			persistUnpackagedState(state);
		},
		remove: (key) => {
			ensureLoaded(state);
			const removed = state.values.delete(key);
			if (!state.loaded) {
				state.deleted.add(key);
			}
			if (removed) {
				persistUnpackagedState(state);
			}
		},
		clear: () => {
			ensureLoaded(state);
			state.values.clear();
			if (!state.loaded) {
				state.cleared = true;
				state.deleted.clear();
			}
			persistUnpackagedState(state);
		},
		flush: () => persistUnpackagedState(state),
		getAllKeys: () => {
			ensureLoaded(state);
			return Array.from(state.values.keys());
		},
	};
}

function getBackend(): SettingsBackend {
	if (_backend) {
		return _backend;
	}
	try {
		void Windows.Storage.ApplicationData.Current.LocalSettings.Values;
		_backend = createPackagedBackend();
		return _backend;
	} catch (err) {
		if (isNoPackageError(err)) {
			_backend = createUnpackagedBackend();
			return _backend;
		}
		throw err;
	}
}

export function hasKey(key: string): boolean | undefined {
	if (!Common.checkKey(key)) {
		return;
	}
	return getBackend().hasKey(key);
}

function getValue(key: string, defaultValue: any): any {
	if (!Common.checkKey(key)) {
		return undefined;
	}
	return getBackend().getValue(key, defaultValue);
}

export function getBoolean(key: string, defaultValue?: boolean): boolean | undefined {
	return getValue(key, defaultValue);
}

export function getString(key: string, defaultValue?: string): string | undefined {
	return getValue(key, defaultValue);
}

export function getNumber(key: string, defaultValue?: number): number | undefined {
	return getValue(key, defaultValue);
}

function setValue(key: string, value: any, valueType: string): void {
	if (!Common.checkKey(key)) {
		return;
	}
	if (!Common.ensureValidValue(value, valueType)) {
		return;
	}
	if (valueType === 'number' && !Number.isFinite(value)) {
		console.error("value: '" + value + "' must be a finite number");
		return;
	}
	getBackend().setValue(key, value);
}

export function setBoolean(key: string, value: boolean): void {
	setValue(key, value, 'boolean');
}

export function setString(key: string, value: string): void {
	setValue(key, value, 'string');
}

export function setNumber(key: string, value: number): void {
	setValue(key, value, 'number');
}

export function remove(key: string): void {
	if (!Common.checkKey(key)) {
		return;
	}
	getBackend().remove(key);
}

export function clear(): void {
	getBackend().clear();
}

export function flush(): boolean {
	return getBackend().flush();
}

export function getAllKeys(): Array<string> {
	return getBackend().getAllKeys();
}
