import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const currentAppPathMock = vi.fn<() => string>();

vi.mock('../../file-system', () => ({
	knownFolders: {
		currentApp: () => ({ path: currentAppPathMock() }),
	},
}));

describe('ui/styling/font (Windows) font scan', () => {
	const originalNativeScript = (globalThis as any).NativeScript;
	const originalMicrosoft = (globalThis as any).Microsoft;

	beforeEach(() => {
		vi.resetModules();
		currentAppPathMock.mockReset();
		(globalThis as any).Microsoft = {
			UI: {
				Xaml: {
					Media: {
						FontFamily: class {
							source: string;
							constructor(source: string) {
								this.source = source;
							}
						},
					},
				},
			},
		};
	});

	afterEach(() => {
		if (originalNativeScript === undefined) {
			delete (globalThis as any).NativeScript;
		} else {
			(globalThis as any).NativeScript = originalNativeScript;
		}
		if (originalMicrosoft === undefined) {
			delete (globalThis as any).Microsoft;
		} else {
			(globalThis as any).Microsoft = originalMicrosoft;
		}
		vi.restoreAllMocks();
	});

	it('scans knownFolders.currentApp().path\\fonts with normalized forward and trailing slashes', async () => {
		const scanMock = vi.fn(() => 'LineAwesome.ttf|Line Awesome Free|Line Awesome Free');
		currentAppPathMock.mockReturnValue('D:/code/dyad/bin/app///');
		(globalThis as any).NativeScript = {
			Widgets: {
				FontHelper: { ScanFontsDirectory: scanMock },
			},
		};

		const fontMod = await import('./font.windows');
		const ff = fontMod.getFontFamilyCached('Line Awesome Free') as any;

		expect(scanMock).toHaveBeenCalledWith('D:\\code\\dyad\\bin\\app\\fonts');
		expect(ff?.source).toBe('ms-appx:///app/fonts/LineAwesome.ttf#Line Awesome Free');
	});

	it('retries font scan if currentApp().path was initially empty', async () => {
		const scanMock = vi.fn(() => 'OpenSans-Regular.ttf|Open Sans|Open Sans');
		currentAppPathMock.mockReturnValueOnce('').mockReturnValue('C:\\Packages\\Dyad\\app');
		(globalThis as any).NativeScript = {
			Widgets: {
				FontHelper: { ScanFontsDirectory: scanMock },
			},
		};

		const fontMod = await import('./font.windows');
		const readySpy = vi.fn();
		fontMod.windows.whenFontScanReady(readySpy);

		// First attempt with empty path must not latch _scanStarted/_scanCompleted.
		fontMod.windows.triggerFontScan();
		expect(scanMock).not.toHaveBeenCalled();
		expect(readySpy).not.toHaveBeenCalled();

		// Second attempt succeeds once currentApp().path is ready.
		const ff = fontMod.getFontFamilyCached('Open Sans') as any;
		expect(scanMock).toHaveBeenCalledWith('C:\\Packages\\Dyad\\app\\fonts');
		expect(readySpy).toHaveBeenCalledTimes(1);
		expect(ff?.source).toBe('ms-appx:///app/fonts/OpenSans-Regular.ttf#Open Sans');
	});
});
