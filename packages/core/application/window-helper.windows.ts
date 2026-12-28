import type { CoreTypes } from '../core-types';
import { getActiveWindow } from './helpers-common';
// @ts-ignore apps resolve this at runtime with path alias in project bundlers
import appConfig from '~/package.json';

type WindowLike = {
	Content?: Microsoft.UI.Xaml.UIElement | null;
	Bounds?: { Width?: number; Height?: number } | null;
	Activate?: () => void;
	Title?: string;
};

type XamlRootLike = {
	Size?: { Width?: number; Height?: number } | null;
	RasterizationScale?: number | null;
	Changed?: unknown;
	ContentIslandEnvironment?: { AppWindowId?: unknown } | null;
};

type FrameworkElementLike = Microsoft.UI.Xaml.FrameworkElement & {
	XamlRoot?: XamlRootLike | null;
};

function getPositiveNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function getBoundsFromSize(size: { Width?: number; Height?: number } | null | undefined): { Width: number; Height: number } | null {
	const width = getPositiveNumber(size?.Width);
	const height = getPositiveNumber(size?.Height);
	if (width == null || height == null) {
		return null;
	}

	return { Width: width, Height: height };
}

let _ownedWindow: WindowLike | null = (globalThis as any).__nsOwnedWindow ?? null;

// Follows the primary role when another window takes it over.
let _primaryWindow: WindowLike | null = null;

// Never adopt the host's Window: closing it ends the runtime.
function resolveCurrentWindow(): WindowLike | null {
	return _primaryWindow || _ownedWindow;
}

/**
 * The primary window, without creating one.
 */
export function findCurrentWindow(): Microsoft.UI.Xaml.Window | null {
	return resolveCurrentWindow() as unknown as Microsoft.UI.Xaml.Window;
}

export function getCurrentWindow(): WindowLike | null {
	const found = resolveCurrentWindow();
	if (found) {
		return found;
	}

	try {
		_ownedWindow = new Microsoft.UI.Xaml.Window() as unknown as WindowLike;
		(globalThis as any).__nsOwnedWindow = _ownedWindow;
	} catch (_e) {
		_ownedWindow = null;
	}
	return _ownedWindow;
}

/**
 * Points screen metrics and density at the primary window.
 */
export function setPrimaryWindow(window: Microsoft.UI.Xaml.Window | null): void {
	const target = window as unknown as WindowLike;
	if (_primaryWindow === target) {
		return;
	}
	_primaryWindow = target;
	invalidateWindowScaleCache();
}

/**
 * Forgets a closed window so lookups never return it.
 */
export function releaseWindow(window: Microsoft.UI.Xaml.Window): void {
	const target = window as unknown as WindowLike;
	if (_primaryWindow === target) {
		_primaryWindow = null;
		invalidateWindowScaleCache();
	}
	if (_ownedWindow === target) {
		_ownedWindow = null;
		(globalThis as any).__nsOwnedWindow = null;
	}
}

export function getCurrentWindowContent<T = Microsoft.UI.Xaml.UIElement>(): T | null {
	return (resolveCurrentWindow()?.Content as T) ?? null;
}

// The active window, falling back to the primary.
function resolveActiveWindow(): WindowLike | null {
	return (getActiveWindow()?.windows?.window as unknown as WindowLike) ?? resolveCurrentWindow();
}

export function getActiveWindowContent<T = Microsoft.UI.Xaml.UIElement>(): T | null {
	return (resolveActiveWindow()?.Content as T) ?? null;
}

export function getActiveWindowBounds(): { Width: number; Height: number } | null {
	return getWindowBounds(resolveActiveWindow() as unknown as Microsoft.UI.Xaml.Window);
}

/**
 * Captions a window with the package display name, which WinUI doesn't inherit.
 * Unpackaged apps have no package, so they fall back to `windows.window.title`.
 */
export function applyDefaultWindowTitle(window: Microsoft.UI.Xaml.Window): void {
	let title = '';
	try {
		title = Windows.ApplicationModel.Package.Current.DisplayName || '';
	} catch (_e) {}
	title ||= appConfig?.windows?.window?.title || '';
	if (title) {
		window.Title = title;
	}
}

const TITLE_BAR_COLORS = {
	light: {
		background: { A: 255, R: 243, G: 243, B: 243 },
		foreground: { A: 255, R: 0, G: 0, B: 0 },
		inactiveForeground: { A: 255, R: 145, G: 145, B: 145 },
		hoverBackground: { A: 255, R: 234, G: 234, B: 234 },
		pressedBackground: { A: 255, R: 237, G: 237, B: 237 },
	},
	dark: {
		background: { A: 255, R: 32, G: 32, B: 32 },
		foreground: { A: 255, R: 255, G: 255, B: 255 },
		inactiveForeground: { A: 255, R: 150, G: 150, B: 150 },
		hoverBackground: { A: 255, R: 45, G: 45, B: 45 },
		pressedBackground: { A: 255, R: 41, G: 41, B: 41 },
	},
};

/**
 * The system title bar stays light whatever the app's appearance. Windows App SDK 1.7+ themes it
 * with PreferredTheme; earlier versions take the system's light or dark caption colors.
 */
export function setWindowTitleBarAppearance(window: Microsoft.UI.Xaml.Window, appearance: 'dark' | 'light'): boolean {
	const bar = (window as any)?.AppWindow?.TitleBar;
	if (!bar) {
		return false;
	}
	try {
		const TitleBarTheme = (Microsoft.UI.Windowing as any).TitleBarTheme;
		if (TitleBarTheme?.Dark !== undefined) {
			bar.PreferredTheme = appearance === 'dark' ? TitleBarTheme.Dark : TitleBarTheme.Light;
			return true;
		}
	} catch (_e) {}
	// Custom extended titlebars rely on transparent caption backgrounds; do not overwrite them
	// with opaque light/dark fallback colors on Windows App SDK < 1.7.
	try {
		if (bar.ExtendsContentIntoTitleBar) {
			return false;
		}
		const colors = TITLE_BAR_COLORS[appearance];
		bar.BackgroundColor = colors.background;
		bar.ForegroundColor = colors.foreground;
		bar.InactiveBackgroundColor = colors.background;
		bar.InactiveForegroundColor = colors.inactiveForeground;
		bar.ButtonBackgroundColor = colors.background;
		bar.ButtonForegroundColor = colors.foreground;
		bar.ButtonInactiveBackgroundColor = colors.background;
		bar.ButtonInactiveForegroundColor = colors.inactiveForeground;
		bar.ButtonHoverBackgroundColor = colors.hoverBackground;
		bar.ButtonHoverForegroundColor = colors.foreground;
		bar.ButtonPressedBackgroundColor = colors.pressedBackground;
		bar.ButtonPressedForegroundColor = colors.foreground;
		return true;
	} catch (_e) {
		return false;
	}
}

/**
 * The window content's theme, falling back to app and system settings.
 */
export function getWindowSystemAppearance(window: Microsoft.UI.Xaml.Window | null): 'dark' | 'light' | null {
	try {
		const content: any = (window as unknown as WindowLike)?.Content;

		const actualTheme = content?.ActualTheme;
		const ElementTheme = Microsoft.UI.Xaml.ElementTheme;
		if (typeof actualTheme === 'number' && ElementTheme) {
			if (actualTheme === ElementTheme.Dark) return 'dark';
			if (actualTheme === ElementTheme.Light) return 'light';
		}

		const appTheme = Microsoft.UI.Xaml.Application.Current.RequestedTheme;
		const ApplicationTheme = Microsoft.UI.Xaml.ApplicationTheme;
		if (appTheme === ApplicationTheme.Dark) return 'dark';
		if (appTheme === ApplicationTheme.Light) return 'light';

		const UISettings = Windows.UI.ViewManagement.UISettings;
		const ui = new UISettings();
		const foreground = ui.GetColorValue(Windows.UI.ViewManagement.UIColorType.Foreground);
		if (!foreground) {
			return null;
		}

		// In dark mode Windows uses a light (near-white) foreground color
		return foreground.R > 128 ? 'dark' : 'light';
	} catch (e) {}

	return null;
}

export function getWindowLayoutDirection(window: Microsoft.UI.Xaml.Window | null): CoreTypes.LayoutDirectionType | null {
	const content = (window as unknown as WindowLike)?.Content as Microsoft.UI.Xaml.FrameworkElement;
	if (!content) {
		return null;
	}

	return content.FlowDirection === Microsoft.UI.Xaml.FlowDirection.RightToLeft ? 'rtl' : 'ltr';
}

export function getWindowOrientation(window: Microsoft.UI.Xaml.Window | null): 'portrait' | 'landscape' | 'unknown' {
	const bounds = getWindowBounds(window);
	if (!bounds || bounds.Width === bounds.Height) {
		return 'unknown';
	}

	return bounds.Width >= bounds.Height ? 'landscape' : 'portrait';
}

interface XamlRootWatchEntry {
	delegate: unknown;
	sizeListeners: Set<(size: { Width: number; Height: number }) => void>;
}

const _xamlRootWatches = new WeakMap<object, XamlRootWatchEntry>();
let _scaleCache = new WeakMap<object, number>();

export function invalidateWindowScaleCache(): void {
	_scaleCache = new WeakMap<object, number>();
}

function _ensureXamlRootWatch(xamlRoot: XamlRootLike | null | undefined): XamlRootWatchEntry | null {
	if (!xamlRoot || typeof xamlRoot !== 'object') {
		return null;
	}
	const existing = _xamlRootWatches.get(xamlRoot);
	if (existing) {
		return existing;
	}
	const entry: XamlRootWatchEntry = {
		delegate: null,
		sizeListeners: new Set(),
	};
	try {
		const del = NSWinRT.asDelegate(
			'Windows.Foundation.TypedEventHandler`2<Microsoft.UI.Xaml.XamlRoot,Microsoft.UI.Xaml.XamlRootChangedEventArgs>',
			(sender: XamlRootLike) => {
				const s = getPositiveNumber(sender?.RasterizationScale);
				if (s !== null) {
					_scaleCache.set(xamlRoot, s);
				} else {
					_scaleCache.delete(xamlRoot);
				}
				const bounds = getBoundsFromSize(sender?.Size);
				if (bounds && entry.sizeListeners.size > 0) {
					for (const listener of Array.from(entry.sizeListeners)) {
						try {
							listener(bounds);
						} catch (_e) {}
					}
				}
			}
		);
		entry.delegate = del;
		xamlRoot.Changed = del;
		_xamlRootWatches.set(xamlRoot, entry);
		return entry;
	} catch (_e) {
		return null;
	}
}

/**
 * @internal - subscribes to size changes on a specific XamlRoot without clobbering Window.SizeChanged.
 */
export function onXamlRootSizeChanged(xamlRoot: XamlRootLike | null | undefined, listener: (size: { Width: number; Height: number }) => void): () => void {
	const entry = _ensureXamlRootWatch(xamlRoot);
	if (!entry) {
		return () => {};
	}
	entry.sizeListeners.add(listener);
	return () => {
		entry.sizeListeners.delete(listener);
	};
}

/**
 * @internal - re-reads the scale after the primary content changes.
 */
export function onPrimaryWindowContentChanged(): void {
	invalidateWindowScaleCache();
}

export function getWindowScaleForXamlRoot(xamlRoot: XamlRootLike | null | undefined): number {
	if (!xamlRoot || typeof xamlRoot !== 'object') {
		return 1;
	}
	const cached = _scaleCache.get(xamlRoot);
	if (cached !== undefined) {
		return cached;
	}
	const scale = getPositiveNumber(xamlRoot.RasterizationScale);
	if (scale !== null) {
		if (_ensureXamlRootWatch(xamlRoot)) {
			_scaleCache.set(xamlRoot, scale);
		}
		return scale;
	}
	return 1;
}

export function getCurrentWindowScale(preferredElement?: FrameworkElementLike | null): number {
	const preferredRoot = preferredElement?.XamlRoot;
	if (preferredRoot) {
		return getWindowScaleForXamlRoot(preferredRoot);
	}
	const window = resolveCurrentWindow();
	const content = window?.Content as FrameworkElementLike | null | undefined;
	const xamlRoot = content?.XamlRoot;
	if (xamlRoot) {
		return getWindowScaleForXamlRoot(xamlRoot);
	}
	return 1;
}

const _appWindows = new WeakMap<object, any>();

function getAppWindow(xamlRoot: any): any {
	const cached = _appWindows.get(xamlRoot);
	if (cached) {
		return cached;
	}
	let appWindow = null;
	try {
		const id = xamlRoot.ContentIslandEnvironment?.AppWindowId;
		appWindow = id ? Microsoft.UI.Windowing.AppWindow.GetFromWindowId(id) : null;
	} catch (_e) {}
	appWindow ??= (getCurrentWindow() as any)?.AppWindow ?? null;
	if (appWindow) {
		_appWindows.set(xamlRoot, appWindow);
	}
	return appWindow;
}

export function getClientOriginOnScreen(xamlRoot: any): { x: number; y: number } | null {
	if (!xamlRoot) {
		return null;
	}
	const appWindow = getAppWindow(xamlRoot);
	if (!appWindow) {
		return null;
	}
	try {
		const position = appWindow.Position;
		const size = appWindow.Size;
		const client = appWindow.ClientSize;
		const border = Math.max(0, (size.Width - client.Width) / 2);
		const top = Math.max(0, size.Height - client.Height - border);
		const scale = getWindowScaleForXamlRoot(xamlRoot);
		return { x: (position.X + border) / scale, y: (position.Y + top) / scale };
	} catch (_e) {
		return null;
	}
}

export function getCurrentWindowBounds(preferredElement?: FrameworkElementLike | null): { Width: number; Height: number } | null {
	return getWindowBounds(resolveCurrentWindow() as unknown as Microsoft.UI.Xaml.Window, preferredElement);
}

export function getWindowBounds(xamlWindow: Microsoft.UI.Xaml.Window | null, preferredElement?: FrameworkElementLike | null): { Width: number; Height: number } | null {
	const window = xamlWindow as unknown as WindowLike;
	const windowBounds = getBoundsFromSize(window?.Bounds);
	if (windowBounds) {
		return windowBounds;
	}

	const content = ((window?.Content as FrameworkElementLike | null | undefined) ?? preferredElement) as FrameworkElementLike | null;
	const contentXamlRootBounds = getBoundsFromSize(content?.XamlRoot?.Size);
	if (contentXamlRootBounds) {
		return contentXamlRootBounds;
	}

	const xamlRootBounds = getBoundsFromSize(preferredElement?.XamlRoot?.Size);
	if (xamlRootBounds) {
		return xamlRootBounds;
	}

	const measured = (content ?? window?.Content) as any;
	const width = getPositiveNumber(measured?.ActualWidth ?? measured?.Width);
	const height = getPositiveNumber(measured?.ActualHeight ?? measured?.Height);
	if (width == null || height == null) {
		return null;
	}

	return { Width: width, Height: height };
}
