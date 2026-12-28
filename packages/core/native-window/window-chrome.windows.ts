import { knownFolders } from '../file-system';
import { toStoragePath } from '../file-system/file-system-access.windows';
import type { WindowCustomTitleBarOptions, WindowRect, WindowTitleBarColor } from './native-window-interfaces';

export interface WinRtColor {
	A: number;
	R: number;
	G: number;
	B: number;
}

export interface RectInt32Like {
	X: number;
	Y: number;
	Width: number;
	Height: number;
}

export interface OverlappedPresenterLike {
	State?: number;
	IsMaximizable?: boolean;
	PreferredMinimumWidth?: number | null;
	PreferredMinimumHeight?: number | null;
	PreferredMaximumWidth?: number | null;
	PreferredMaximumHeight?: number | null;
	Minimize?(): void;
	Maximize?(): void;
	Restore?(): void;
}

export interface TitleBarLike {
	ExtendsContentIntoTitleBar?: boolean;
	PreferredHeightOption?: number;
	BackgroundColor?: WinRtColor;
	InactiveBackgroundColor?: WinRtColor;
	ForegroundColor?: WinRtColor;
	InactiveForegroundColor?: WinRtColor;
	ButtonBackgroundColor?: WinRtColor;
	ButtonInactiveBackgroundColor?: WinRtColor;
	ButtonForegroundColor?: WinRtColor;
	ButtonInactiveForegroundColor?: WinRtColor;
	ButtonHoverBackgroundColor?: WinRtColor;
	ButtonHoverForegroundColor?: WinRtColor;
	ButtonPressedBackgroundColor?: WinRtColor;
	ButtonPressedForegroundColor?: WinRtColor;
	ResetToDefault?(): void;
	SetDragRectangles?(rects: RectInt32Like[]): void;
}

export interface NonClientSourceLike {
	SetRegionRects?(kind: unknown, rects: RectInt32Like[]): void;
	ClearRegionRects?(kind: unknown): void;
}

export interface AppWindowLike {
	Id?: unknown;
	Presenter?: OverlappedPresenterLike | null;
	TitleBar?: TitleBarLike | null;
	Closing?: unknown;
	SetIcon?(path: string): void;
}

export interface WindowChromeHostLike {
	GetWindowScale?(window: Microsoft.UI.Xaml.Window): number;
	SetWindowIcon?(window: Microsoft.UI.Xaml.Window, iconPath: string): boolean;
	SetCustomTitleBar?(window: Microsoft.UI.Xaml.Window, extend: boolean, heightOption?: number): boolean;
	SetDragRegions?(window: Microsoft.UI.Xaml.Window, dragXywh: number[] | null, passthroughXywh: number[] | null, maximizeXywh: number[] | null): boolean;
	SetMinMaxSize?(window: Microsoft.UI.Xaml.Window, minWidthDip: number, minHeightDip: number, maxWidthDip: number, maxHeightDip: number): boolean;
}

const TRANSPARENT_COLOR: WinRtColor = { A: 0, R: 0, G: 0, B: 0 };

const TITLE_BAR_HEIGHT_MAP = {
	standard: 0,
	tall: 1,
	collapsed: 2,
} as const;

type TitleBarColorOptionKey = keyof Omit<WindowCustomTitleBarOptions, 'preferredHeightOption'>;

const TITLE_BAR_COLOR_PROPS: ReadonlyArray<readonly [TitleBarColorOptionKey, keyof TitleBarLike, boolean]> = [
	['buttonBackgroundColor', 'ButtonBackgroundColor', false],
	['buttonInactiveBackgroundColor', 'ButtonInactiveBackgroundColor', false],
	['buttonForegroundColor', 'ButtonForegroundColor', true],
	['buttonInactiveForegroundColor', 'ButtonInactiveForegroundColor', true],
	['buttonHoverBackgroundColor', 'ButtonHoverBackgroundColor', true],
	['buttonHoverForegroundColor', 'ButtonHoverForegroundColor', true],
	['buttonPressedBackgroundColor', 'ButtonPressedBackgroundColor', true],
	['buttonPressedForegroundColor', 'ButtonPressedForegroundColor', true],
];

function toWinRtColor(color: WindowTitleBarColor): WinRtColor {
	return { A: color.a ?? 255, R: color.r, G: color.g, B: color.b };
}

export function getWindowChromeHost(): WindowChromeHostLike | null {
	try {
		return (globalThis as { NativeScriptHost?: { WindowChrome?: WindowChromeHostLike } }).NativeScriptHost?.WindowChrome ?? null;
	} catch {
		return null;
	}
}

export function getHostWindowScale(window: Microsoft.UI.Xaml.Window | null): number | null {
	if (!window) {
		return null;
	}
	try {
		const host = getWindowChromeHost();
		const scale = host?.GetWindowScale?.(window);
		return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : null;
	} catch {
		return null;
	}
}

export function flattenRectsDip(rects: WindowRect[] | undefined): number[] {
	if (!rects || rects.length === 0) {
		return [];
	}
	const out: number[] = [];
	for (const r of rects) {
		if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.width) || !Number.isFinite(r.height)) {
			continue;
		}
		if (r.width <= 0 || r.height <= 0) {
			continue;
		}
		const x2 = r.x + r.width;
		const y2 = r.y + r.height;
		if (x2 <= 0 || y2 <= 0) {
			continue;
		}
		const x1 = Math.max(0, r.x);
		const y1 = Math.max(0, r.y);
		const ix1 = Math.round(x1);
		const iy1 = Math.round(y1);
		const iw = Math.round(x2) - ix1;
		const ih = Math.round(y2) - iy1;
		if (iw <= 0 || ih <= 0) {
			continue;
		}
		out.push(ix1, iy1, iw, ih);
	}
	return out;
}

export function scaleRectsToPhysical(rects: WindowRect[], scale: number): RectInt32Like[] {
	const out: RectInt32Like[] = [];
	for (const r of rects) {
		if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.width) || !Number.isFinite(r.height)) {
			continue;
		}
		if (r.width <= 0 || r.height <= 0) {
			continue;
		}
		const x2 = r.x + r.width;
		const y2 = r.y + r.height;
		if (x2 <= 0 || y2 <= 0) {
			continue;
		}
		const x1 = Math.max(0, r.x);
		const y1 = Math.max(0, r.y);
		const px1 = Math.round(x1 * scale);
		const py1 = Math.round(y1 * scale);
		const pw = Math.round(x2 * scale) - px1;
		const ph = Math.round(y2 * scale) - py1;
		if (pw <= 0 || ph <= 0) {
			continue;
		}
		out.push({ X: px1, Y: py1, Width: pw, Height: ph });
	}
	return out;
}

function getNonClientPointerSource(appWindow: AppWindowLike | null): { source: NonClientSourceLike; kind: Record<string, unknown> } | null {
	try {
		const NonClientSource = (Microsoft?.UI?.Input as any)?.InputNonClientPointerSource;
		const RegionKind = (Microsoft?.UI?.Input as any)?.NonClientRegionKind;
		if (!NonClientSource?.GetForWindowId || !RegionKind || appWindow?.Id === undefined) {
			return null;
		}
		const source = NonClientSource.GetForWindowId(appWindow.Id) as NonClientSourceLike | null;
		return source ? { source, kind: RegionKind } : null;
	} catch {
		return null;
	}
}

function clearNonClientRegions(appWindow: AppWindowLike | null): void {
	const nc = getNonClientPointerSource(appWindow);
	if (!nc) {
		return;
	}
	for (const key of ['Caption', 'Passthrough', 'Maximize'] as const) {
		const kind = nc.kind[key];
		if (kind === undefined) {
			continue;
		}
		try {
			if (typeof nc.source.ClearRegionRects === 'function') {
				nc.source.ClearRegionRects(kind);
			} else {
				nc.source.SetRegionRects?.(kind, []);
			}
		} catch {
			// Best-effort per region.
		}
	}
}

function applyTitleBarColors(bar: TitleBarLike | null | undefined, options?: WindowCustomTitleBarOptions): boolean {
	if (!bar) {
		return false;
	}
	let hasCustomButtonColors = false;
	try {
		bar.ButtonBackgroundColor = options?.buttonBackgroundColor ? toWinRtColor(options.buttonBackgroundColor) : TRANSPARENT_COLOR;
		bar.ButtonInactiveBackgroundColor = options?.buttonInactiveBackgroundColor ? toWinRtColor(options.buttonInactiveBackgroundColor) : TRANSPARENT_COLOR;
		for (const [optKey, propName, isButtonColor] of TITLE_BAR_COLOR_PROPS) {
			const val = options?.[optKey];
			if (val) {
				(bar as Record<string, unknown>)[propName] = toWinRtColor(val);
				if (isButtonColor) {
					hasCustomButtonColors = true;
				}
			}
		}
	} catch {
		// Ignore unsupported color properties on older hosts.
	}
	return hasCustomButtonColors;
}

export function setCustomTitleBarNative(window: Microsoft.UI.Xaml.Window, appWindow: AppWindowLike | null, enabled: boolean, options?: WindowCustomTitleBarOptions): { applied: boolean; hasCustomButtonColors: boolean } {
	const heightOption = options?.preferredHeightOption ? TITLE_BAR_HEIGHT_MAP[options.preferredHeightOption] : TITLE_BAR_HEIGHT_MAP.standard;
	const host = getWindowChromeHost();

	if (typeof host?.SetCustomTitleBar === 'function') {
		try {
			const ok = Boolean(host.SetCustomTitleBar(window, enabled, enabled ? heightOption : TITLE_BAR_HEIGHT_MAP.standard));
			if (!ok) {
				return { applied: false, hasCustomButtonColors: false };
			}
			const hasCustomButtonColors = enabled ? applyTitleBarColors(appWindow?.TitleBar, options) : false;
			return { applied: true, hasCustomButtonColors };
		} catch {
			return { applied: false, hasCustomButtonColors: false };
		}
	}

	const bar = appWindow?.TitleBar;
	const TitleBarClass = (Microsoft?.UI?.Windowing as any)?.AppWindowTitleBar;
	if (!bar || TitleBarClass?.IsCustomizationSupported?.() === false) {
		return { applied: false, hasCustomButtonColors: false };
	}

	try {
		const HeightOption = (Microsoft?.UI?.Windowing as any)?.TitleBarHeightOption;
		if (!enabled) {
			// WinUI 3 throws E_INVALIDARG if ExtendsContentIntoTitleBar is turned off while
			// PreferredHeightOption is Collapsed; reset to Standard before flipping it off.
			if (HeightOption?.Standard !== undefined) {
				bar.PreferredHeightOption = HeightOption.Standard;
			}
			bar.ExtendsContentIntoTitleBar = false;
			clearNonClientRegions(appWindow);
			try {
				bar.ResetToDefault?.();
			} catch {
				// Best-effort reset.
			}
			return { applied: true, hasCustomButtonColors: false };
		}

		bar.ExtendsContentIntoTitleBar = true;
		if (HeightOption && options?.preferredHeightOption) {
			const mapped = options.preferredHeightOption === 'collapsed' ? HeightOption.Collapsed : options.preferredHeightOption === 'tall' ? HeightOption.Tall : HeightOption.Standard;
			if (mapped !== undefined) {
				bar.PreferredHeightOption = mapped;
			}
		}
		const hasCustomButtonColors = applyTitleBarColors(bar, options);
		return { applied: true, hasCustomButtonColors };
	} catch {
		return { applied: false, hasCustomButtonColors: false };
	}
}

export function setDragRegionsNative(window: Microsoft.UI.Xaml.Window, appWindow: AppWindowLike | null, scale: number, dragRects: WindowRect[], passthroughRects?: WindowRect[], maximizeRects?: WindowRect[]): boolean {
	const host = getWindowChromeHost();
	if (typeof host?.SetDragRegions === 'function') {
		try {
			return Boolean(host.SetDragRegions(window, flattenRectsDip(dragRects), passthroughRects !== undefined ? flattenRectsDip(passthroughRects) : null, maximizeRects !== undefined ? flattenRectsDip(maximizeRects) : null));
		} catch {
			return false;
		}
	}

	if (!appWindow) {
		return false;
	}

	const nc = getNonClientPointerSource(appWindow);
	const TitleBarClass = (Microsoft?.UI?.Windowing as any)?.AppWindowTitleBar;
	const canUseTitleBar = Boolean(appWindow.TitleBar?.SetDragRectangles && TitleBarClass?.IsCustomizationSupported?.() !== false);

	let anyAttempted = false;
	let allSucceeded = true;

	const applyNcRegion = (key: 'Caption' | 'Passthrough' | 'Maximize', rects: WindowRect[]): boolean => {
		const kind = nc?.kind[key];
		if (!nc || kind === undefined) {
			return false;
		}
		const scaled = scaleRectsToPhysical(rects, scale);
		if (scaled.length > 0) {
			if (typeof nc.source.SetRegionRects !== 'function') {
				return false;
			}
			nc.source.SetRegionRects(kind, scaled);
		} else if (typeof nc.source.ClearRegionRects === 'function') {
			nc.source.ClearRegionRects(kind);
		} else if (typeof nc.source.SetRegionRects === 'function') {
			nc.source.SetRegionRects(kind, []);
		} else {
			return false;
		}
		return true;
	};

	// Drag (caption) region: prefer InputNonClientPointerSource(Caption), fall back to TitleBar.SetDragRectangles.
	anyAttempted = true;
	let dragApplied = false;
	try {
		dragApplied = applyNcRegion('Caption', dragRects ?? []);
	} catch {
		dragApplied = false;
	}
	if (!dragApplied) {
		if (canUseTitleBar) {
			try {
				appWindow.TitleBar!.SetDragRectangles!(scaleRectsToPhysical(dragRects ?? [], scale));
				dragApplied = true;
			} catch {
				dragApplied = false;
			}
		}
	}
	if (!dragApplied) {
		allSucceeded = false;
	}

	if (passthroughRects !== undefined) {
		anyAttempted = true;
		try {
			if (!applyNcRegion('Passthrough', passthroughRects)) {
				allSucceeded = false;
			}
		} catch {
			allSucceeded = false;
		}
	}

	if (maximizeRects !== undefined) {
		anyAttempted = true;
		try {
			if (!applyNcRegion('Maximize', maximizeRects)) {
				allSucceeded = false;
			}
		} catch {
			allSucceeded = false;
		}
	}

	return anyAttempted && allSucceeded;
}

export function applyMinMaxSizeNative(window: Microsoft.UI.Xaml.Window, presenter: OverlappedPresenterLike | null, scale: number, minWidthDip: number | null, minHeightDip: number | null, maxWidthDip: number | null, maxHeightDip: number | null): boolean {
	const host = getWindowChromeHost();
	if (typeof host?.SetMinMaxSize === 'function') {
		try {
			return Boolean(host.SetMinMaxSize(window, minWidthDip ?? 0, minHeightDip ?? 0, maxWidthDip ?? 0, maxHeightDip ?? 0));
		} catch {
			return false;
		}
	}

	if (!presenter) {
		return false;
	}

	try {
		presenter.PreferredMinimumWidth = minWidthDip == null ? null : Math.round(minWidthDip * scale);
		presenter.PreferredMinimumHeight = minHeightDip == null ? null : Math.round(minHeightDip * scale);
		presenter.PreferredMaximumWidth = maxWidthDip == null ? null : Math.round(maxWidthDip * scale);
		presenter.PreferredMaximumHeight = maxHeightDip == null ? null : Math.round(maxHeightDip * scale);
		return true;
	} catch {
		return false;
	}
}

export function resolveWindowIconPath(iconPath: string): string | null {
	if (!iconPath) {
		return null;
	}
	if (/^~[\\/]/.test(iconPath)) {
		const rel = toStoragePath(iconPath.slice(2)).replace(/^\\+/, '');
		if (!rel) {
			return null;
		}
		const appRoot = toStoragePath(knownFolders.currentApp()?.path ?? '');
		if (!appRoot) {
			return null;
		}
		return appRoot.endsWith('\\') ? `${appRoot}${rel}` : `${appRoot}\\${rel}`;
	}
	const normalized = toStoragePath(iconPath);
	return normalized || null;
}

export function setWindowIconNative(window: Microsoft.UI.Xaml.Window, appWindow: AppWindowLike | null, iconPath: string): boolean {
	const resolved = resolveWindowIconPath(iconPath);
	if (!resolved) {
		return false;
	}
	const host = getWindowChromeHost();
	if (typeof host?.SetWindowIcon === 'function') {
		try {
			return Boolean(host.SetWindowIcon(window, resolved));
		} catch {
			return false;
		}
	}
	if (!appWindow?.SetIcon) {
		return false;
	}
	try {
		appWindow.SetIcon(resolved);
		return true;
	} catch {
		return false;
	}
}
