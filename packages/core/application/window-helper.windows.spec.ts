import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	getClientOriginOnScreen,
	getCurrentWindowScale,
	getWindowScaleForXamlRoot,
	invalidateWindowScaleCache,
	onXamlRootSizeChanged,
	setWindowTitleBarAppearance,
} from './window-helper.windows';

describe('Windows window-helper (per-XamlRoot DPI, resize subscriptions, titlebar guard)', () => {
	const prevGlobals = {
		Microsoft: (globalThis as any).Microsoft,
		NSWinRT: (globalThis as any).NSWinRT,
	};

	beforeEach(() => {
		invalidateWindowScaleCache();
		(globalThis as any).NSWinRT = {
			asDelegate: (_type: string, fn: any) => fn,
		};
		(globalThis as any).Microsoft = {
			UI: {
				Windowing: {
					AppWindow: {
						GetFromWindowId: (id: any) => id._appWindow,
					},
				},
			},
		};
	});

	afterEach(() => {
		(globalThis as any).Microsoft = prevGlobals.Microsoft;
		(globalThis as any).NSWinRT = prevGlobals.NSWinRT;
	});

	it('scopes DPI scale per XamlRoot, retains Changed delegate, and computes getClientOriginOnScreen with target scale', () => {
		const appWinA = { Position: { X: 250, Y: 125 }, Size: { Width: 1000, Height: 800 }, ClientSize: { Width: 1000, Height: 800 } };
		const appWinB = { Position: { X: 400, Y: 200 }, Size: { Width: 1000, Height: 800 }, ClientSize: { Width: 1000, Height: 800 } };

		const rootA: any = {
			RasterizationScale: 1.25,
			Size: { Width: 800, Height: 600 },
			Changed: null,
			ContentIslandEnvironment: { AppWindowId: { _appWindow: appWinA } },
		};
		const rootB: any = {
			RasterizationScale: 2.0,
			Size: { Width: 500, Height: 400 },
			Changed: null,
			ContentIslandEnvironment: { AppWindowId: { _appWindow: appWinB } },
		};

		expect(getWindowScaleForXamlRoot(rootA)).toBe(1.25);
		expect(getWindowScaleForXamlRoot(rootB)).toBe(2.0);
		expect(getCurrentWindowScale({ XamlRoot: rootA } as any)).toBe(1.25);
		expect(getCurrentWindowScale({ XamlRoot: rootB } as any)).toBe(2.0);

		expect(getClientOriginOnScreen(rootA)).toEqual({ x: 200, y: 100 });
		expect(getClientOriginOnScreen(rootB)).toEqual({ x: 200, y: 100 });

		// DPI change on rootA updates ONLY rootA via the retained Changed delegate.
		rootA.RasterizationScale = 2.5;
		rootA.Changed(rootA, {});
		expect(getWindowScaleForXamlRoot(rootA)).toBe(2.5);
		expect(getWindowScaleForXamlRoot(rootB)).toBe(2.0);
		expect(getClientOriginOnScreen(rootA)).toEqual({ x: 100, y: 50 });

		// Cache invalidation re-reads fresh scale from XamlRoot.
		rootB.RasterizationScale = 1.5;
		invalidateWindowScaleCache();
		expect(getWindowScaleForXamlRoot(rootB)).toBe(1.5);
	});

	it('multiplexes onXamlRootSizeChanged listeners and unsubscribes cleanly', () => {
		const root: any = { RasterizationScale: 1, Size: { Width: 800, Height: 600 }, Changed: null };
		const sizes1: Array<{ Width: number; Height: number }> = [];
		const sizes2: Array<{ Width: number; Height: number }> = [];

		const unsub1 = onXamlRootSizeChanged(root, (s) => sizes1.push(s));
		const unsub2 = onXamlRootSizeChanged(root, (s) => sizes2.push(s));

		root.Size = { Width: 1200, Height: 900 };
		root.Changed(root, {});
		expect(sizes1).toEqual([{ Width: 1200, Height: 900 }]);
		expect(sizes2).toEqual([{ Width: 1200, Height: 900 }]);

		unsub1();
		root.Size = { Width: 1400, Height: 1000 };
		root.Changed(root, {});
		expect(sizes1).toEqual([{ Width: 1200, Height: 900 }]);
		expect(sizes2).toEqual([
			{ Width: 1200, Height: 900 },
			{ Width: 1400, Height: 1000 },
		]);

		unsub2();
	});

	it('preserves extended custom titlebars on WinAppSDK < 1.7, supports PreferredTheme on 1.7+, and handles throwing ExtendsContentIntoTitleBar', () => {
		const customBar: any = {
			ExtendsContentIntoTitleBar: true,
			BackgroundColor: 'transparent',
			ButtonBackgroundColor: 'transparent',
		};
		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: customBar } } as any, 'dark')).toBe(false);
		expect(customBar.BackgroundColor).toBe('transparent');
		expect(customBar.ButtonBackgroundColor).toBe('transparent');

		// Throwing ExtendsContentIntoTitleBar getter returns false safely without throwing.
		const throwingBar: any = {
			get ExtendsContentIntoTitleBar() {
				throw new Error('RO_E_CLOSED');
			},
		};
		expect(() => setWindowTitleBarAppearance({ AppWindow: { TitleBar: throwingBar } } as any, 'dark')).not.toThrow();
		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: throwingBar } } as any, 'dark')).toBe(false);

		// Standard titlebar applies fallback colors on WinAppSDK < 1.7.
		const stdBar: any = { ExtendsContentIntoTitleBar: false };
		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: stdBar } } as any, 'dark')).toBe(true);
		expect(stdBar.BackgroundColor).toEqual({ A: 255, R: 32, G: 32, B: 32 });

		// WinAppSDK 1.7+ uses PreferredTheme even when ExtendsContentIntoTitleBar is true.
		(globalThis as any).Microsoft.UI.Windowing.TitleBarTheme = { Light: 0, Dark: 1 };
		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: customBar } } as any, 'dark')).toBe(true);
		expect(customBar.PreferredTheme).toBe(1);
	});
});
