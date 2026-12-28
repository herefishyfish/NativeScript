import type { View } from '../ui/core/view';
import type { NavigationEntry } from '../ui/frame/frame-interfaces';
import { CoreTypes } from '../core-types';
import type { MediaQueryContext } from '../media-query-list';
import { layout } from '../utils/layout-helper';
import { getAutoSystemAppearanceChanged } from '../application/helpers-common';
import { getCurrentWindowScale, getWindowBounds, getWindowLayoutDirection, getWindowOrientation, getWindowSystemAppearance, onPrimaryWindowContentChanged, releaseWindow, setWindowTitleBarAppearance } from '../application/window-helper.windows';
import { NativeWindow } from './native-window-common';
import { NativeWindowEvents, type WindowClosingEventData, type WindowCustomTitleBarOptions, type WindowRect } from './native-window-interfaces';
import type { WindowRole } from './window-base';
import { applyMinMaxSizeNative, getHostWindowScale, getWindowChromeHost, setCustomTitleBarNative, setDragRegionsNative, setWindowIconNative, type AppWindowLike, type OverlappedPresenterLike } from './window-chrome.windows';

/**
 * Native window lifecycle callbacks, implemented by the application.
 */
export interface WindowsWindowLifecycle {
	activated(window: WindowsNativeWindow, active: boolean): void;
	visibilityChanged(window: WindowsNativeWindow, visible: boolean): void;
	resized(window: WindowsNativeWindow): void;
	closed(window: WindowsNativeWindow): void;
}

// Wait for a resize drag to settle.
const RESIZE_SETTLE_MS = 80;

interface SizeBoundsDip {
	width: number | null;
	height: number | null;
}

/**
 * Windows implementation of NativeWindow.
 * Wraps a WinUI 3 Microsoft.UI.Xaml.Window.
 */
export class WindowsNativeWindow extends NativeWindow {
	private _window: Microsoft.UI.Xaml.Window;
	private _appWindow: AppWindowLike | null = null;
	private _lifecycle: WindowsWindowLifecycle;
	private _contentView: View;
	private _shown = false;
	private _closingInProgress = false;
	private _hasCustomTitleBarColors = false;
	private _minSizeDip: SizeBoundsDip | null = null;
	private _maxSizeDip: SizeBoundsDip | null = null;
	// Held so the delegates stay alive until close.
	private _activatedHandler: unknown;
	private _visibilityHandler: unknown;
	private _closingHandler: unknown;
	private _closedHandler: unknown;
	private _sizeChangedHandler: unknown;
	private _scaleChangedHandler: unknown;
	private _watchedScaleXamlRoot: any = null;
	private _resizeTimer: ReturnType<typeof setTimeout> | null = null;
	private _lastWidth = NaN;
	private _lastHeight = NaN;

	constructor(window: Microsoft.UI.Xaml.Window, id?: string, isPrimary = false, role: WindowRole = 'application') {
		super(id, isPrimary, role);
		this._window = window;
	}

	get windows() {
		const window = this._window;
		if (!window) {
			return undefined;
		}
		return { window };
	}

	/**
	 * @internal – subscribe to the native window's lifecycle.
	 */
	_attachNativeEvents(lifecycle: WindowsWindowLifecycle): void {
		const window = this._window;
		if (!window || this._lifecycle) {
			return;
		}
		this._lifecycle = lifecycle;

		const bounds = getWindowBounds(window);
		this._lastWidth = bounds?.Width ?? NaN;
		this._lastHeight = bounds?.Height ?? NaN;

		this._activatedHandler = NSWinRT.asDelegate((_sender: unknown, args: Microsoft.UI.Xaml.WindowActivatedEventArgs) => {
			const active = args?.WindowActivationState !== Microsoft.UI.Xaml.WindowActivationState.Deactivated;
			this._notifyEvent(active ? NativeWindowEvents.activate : NativeWindowEvents.deactivate);
			this._lifecycle?.activated(this, active);
		});
		window.Activated = this._activatedHandler as never;

		this._visibilityHandler = NSWinRT.asDelegate((_sender: unknown, args: Microsoft.UI.Xaml.WindowVisibilityChangedEventArgs) => {
			const visible = !!args?.Visible;
			this._notifyEvent(visible ? NativeWindowEvents.foreground : NativeWindowEvents.background);
			this._lifecycle?.visibilityChanged(this, visible);
		});
		window.VisibilityChanged = this._visibilityHandler as never;

		this._sizeChangedHandler = NSWinRT.asDelegate(() => this._onSizeChanged());
		window.SizeChanged = this._sizeChangedHandler as never;

		this._closedHandler = NSWinRT.asDelegate(() => {
			const lifecycle = this._lifecycle;
			this._surfaceGone = true;
			this._detachNativeEvents();
			lifecycle?.closed(this);
		});
		window.Closed = this._closedHandler as never;

		const appWindow = this._getAppWindow();
		if (appWindow) {
			this._appWindow = appWindow;
			this._closingHandler = NSWinRT.asDelegate((_sender: unknown, args: { Cancel?: boolean }) => {
				if (this._closingInProgress) {
					return;
				}
				const eventData: WindowClosingEventData = {
					eventName: NativeWindowEvents.closing,
					object: this,
					window: this,
					cancel: false,
				};
				this._closingInProgress = true;
				try {
					this.notify(eventData);
				} finally {
					this._closingInProgress = false;
					if (eventData.cancel && args) {
						args.Cancel = true;
					}
				}
			});
			try {
				appWindow.Closing = this._closingHandler as never;
			} catch (_e) {
				this._closingHandler = null;
			}
		}
	}

	private _detachNativeEvents(): void {
		if (this._resizeTimer) {
			clearTimeout(this._resizeTimer);
			this._resizeTimer = null;
		}

		this._detachScaleWatcher();

		const appWindow = this._appWindow;
		if (appWindow && this._closingHandler && !this._surfaceGone) {
			try {
				appWindow.Closing = null;
			} catch (_e) {}
		}

		const window = this._window;
		if (window && !this._surfaceGone) {
			window.Activated = null;
			window.VisibilityChanged = null;
			window.SizeChanged = null;
			window.Closed = null;
		}

		this._activatedHandler = null;
		this._visibilityHandler = null;
		this._sizeChangedHandler = null;
		this._closingHandler = null;
		this._closedHandler = null;
		this._appWindow = null;
		this._lifecycle = null;
	}

	private _attachScaleWatcher(): void {
		if (this._surfaceGone || (!this._minSizeDip && !this._maxSizeDip)) {
			return;
		}
		// Host WindowChrome handles WM_DPICHANGED directly via WM_GETMINMAXINFO.
		if (typeof getWindowChromeHost()?.SetMinMaxSize === 'function') {
			return;
		}
		const xamlRoot = (this._window?.Content as any)?.XamlRoot;
		if (!xamlRoot || xamlRoot === this._watchedScaleXamlRoot) {
			return;
		}
		this._detachScaleWatcher();
		try {
			const handler = NSWinRT.asDelegate('Windows.Foundation.TypedEventHandler`2<Microsoft.UI.Xaml.XamlRoot,Microsoft.UI.Xaml.XamlRootChangedEventArgs>', () => {
				this._applyStoredMinMaxSize();
			});
			xamlRoot.Changed = handler;
			this._watchedScaleXamlRoot = xamlRoot;
			this._scaleChangedHandler = handler;
		} catch (_e) {}
	}

	private _detachScaleWatcher(): void {
		if (this._watchedScaleXamlRoot && !this._surfaceGone) {
			try {
				this._watchedScaleXamlRoot.Changed = null;
			} catch (_e) {}
		}
		this._watchedScaleXamlRoot = null;
		this._scaleChangedHandler = null;
	}

	private _onSizeChanged(): void {
		if (this._resizeTimer) {
			clearTimeout(this._resizeTimer);
		}
		this._resizeTimer = setTimeout(() => {
			this._resizeTimer = null;
			const bounds = getWindowBounds(this._window);
			const width = bounds?.Width ?? NaN;
			const height = bounds?.Height ?? NaN;
			if (!(width > 0) || !(height > 0)) {
				return;
			}
			if (Math.abs(width - this._lastWidth) < 1 && Math.abs(height - this._lastHeight) < 1) {
				return;
			}
			this._lastWidth = width;
			this._lastHeight = height;
			this._lifecycle?.resized(this);
		}, RESIZE_SETTLE_MS);
	}

	/**
	 * @internal – uses the settled size to avoid a native read per view.
	 */
	_getMediaQueryContext(): MediaQueryContext | undefined {
		let width = this._lastWidth;
		let height = this._lastHeight;
		if (!(width > 0) || !(height > 0)) {
			if (this._surfaceGone) {
				return undefined;
			}
			const bounds = getWindowBounds(this._window);
			if (!bounds) {
				return undefined;
			}
			width = this._lastWidth = bounds.Width;
			height = this._lastHeight = bounds.Height;
		}

		return {
			// Same density as query lengths, so the comparison is in DIPs.
			width: layout.toDevicePixels(width),
			height: layout.toDevicePixels(height),
			orientation: width === height ? 'unknown' : width > height ? 'landscape' : 'portrait',
			systemAppearance: this._systemAppearance ?? this._getSystemAppearance(),
		};
	}

	/**
	 * @internal – re-read the orientation after a resize.
	 * @returns whether the orientation changed.
	 */
	_updateOrientation(): boolean {
		const previous = this._orientation;
		this._setOrientation(this._getOrientation());

		return previous !== this._orientation;
	}

	setContent(content: View | NavigationEntry | string): void {
		super.setContent(content);

		// After contentLoaded so initRootView runs first; moved views stay loaded.
		const rootView = this._rootView;
		if (rootView && !rootView.isLoaded) {
			rootView.callLoaded();
		}

		// Stay hidden until there is content to show.
		if (!this._shown && this._window) {
			this._shown = true;
			this._window.Activate();
		}
	}

	protected _setNativeContent(view: View): void {
		const window = this._window;
		if (!window) {
			throw new Error('NativeWindow: Window is no longer available.');
		}

		const previous = this._contentView;
		if (previous && previous !== view && previous.isLoaded) {
			previous.callUnloaded();
		}

		this._contentView = view;
		window.Content = view.nativeViewProtected;

		if (this.isPrimary) {
			onPrimaryWindowContentChanged();
		}

		if (getAutoSystemAppearanceChanged()) {
			const appearance = this.systemAppearance();
			if (appearance) {
				setWindowTitleBarAppearance(window, appearance, { preserveButtonColors: this._hasCustomTitleBarColors });
			}
		}

		if (this._minSizeDip || this._maxSizeDip) {
			this._applyStoredMinMaxSize();
			this._attachScaleWatcher();
		}
	}

	protected _onReleaseRootView(rootView: View): void {
		if (this._contentView === rootView) {
			this._detachScaleWatcher();
			this._contentView = null;
			if (this._window && !this._surfaceGone) {
				this._window.Content = null;
			}
		}
	}

	_setSystemAppearance(value: 'dark' | 'light'): void {
		super._setSystemAppearance(value);

		if (this._window && getAutoSystemAppearanceChanged()) {
			setWindowTitleBarAppearance(this._window, value, { preserveButtonColors: this._hasCustomTitleBarColors });
		}
	}

	/**
	 * Close this window.
	 */
	close(): void {
		if (this._surfaceGone || this._closingInProgress) {
			return;
		}

		this._closingInProgress = true;
		try {
			const eventData: WindowClosingEventData = {
				eventName: NativeWindowEvents.closing,
				object: this,
				window: this,
				cancel: false,
			};
			this.notify(eventData);
			if (eventData.cancel) {
				return;
			}
			this._window?.Close();
		} finally {
			this._closingInProgress = false;
		}
	}

	// --- Desktop window controls & chrome ---

	private _getAppWindow(): AppWindowLike | null {
		if (this._surfaceGone || !this._window) {
			return null;
		}
		if (this._appWindow) {
			return this._appWindow;
		}
		try {
			const appWindow = ((this._window as any).AppWindow ?? null) as AppWindowLike | null;
			if (appWindow) {
				this._appWindow = appWindow;
			}
			return appWindow;
		} catch (_e) {
			return null;
		}
	}

	private _getOverlappedPresenter(): OverlappedPresenterLike | null {
		try {
			const presenter = this._getAppWindow()?.Presenter;
			if (!presenter) {
				return null;
			}
			return typeof presenter.Minimize === 'function' || presenter.State !== undefined ? presenter : null;
		} catch (_e) {
			return null;
		}
	}

	private _getWindowScale(): number {
		const hostScale = getHostWindowScale(this._window);
		if (hostScale !== null) {
			return hostScale;
		}
		try {
			const xamlRoot = (this._window?.Content as any)?.XamlRoot;
			const scale = xamlRoot?.RasterizationScale;
			if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) {
				return scale;
			}
		} catch (_e) {}
		return getCurrentWindowScale(this._window?.Content as any);
	}

	private _hasPresenterState(stateName: 'Maximized' | 'Minimized'): boolean {
		try {
			const presenter = this._getOverlappedPresenter();
			const stateEnum = (Microsoft?.UI?.Windowing as any)?.OverlappedPresenterState;
			const expected = stateEnum?.[stateName];
			return Boolean(presenter && expected !== undefined && presenter.State === expected);
		} catch (_e) {
			return false;
		}
	}

	get isMaximized(): boolean {
		return this._hasPresenterState('Maximized');
	}

	get isMinimized(): boolean {
		return this._hasPresenterState('Minimized');
	}

	minimize(): void {
		try {
			this._getOverlappedPresenter()?.Minimize?.();
		} catch (_e) {}
	}

	maximize(): void {
		try {
			const presenter = this._getOverlappedPresenter();
			if (presenter && presenter.IsMaximizable !== false) {
				presenter.Maximize?.();
			}
		} catch (_e) {}
	}

	restore(): void {
		try {
			this._getOverlappedPresenter()?.Restore?.();
		} catch (_e) {}
	}

	private _normalizeBound(value: number | null, current: number | null): number | null {
		if (value === null) {
			return null;
		}
		return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : current;
	}

	private _setSizeBounds(kind: 'min' | 'max', width: number | null, height: number | null): void {
		if (this._surfaceGone || !this._window) {
			return;
		}
		const prev = kind === 'min' ? this._minSizeDip : this._maxSizeDip;
		const next: SizeBoundsDip = {
			width: this._normalizeBound(width, prev?.width ?? null),
			height: this._normalizeBound(height, prev?.height ?? null),
		};
		const stored = next.width === null && next.height === null ? null : next;
		if (kind === 'min') {
			this._minSizeDip = stored;
		} else {
			this._maxSizeDip = stored;
		}
		this._applyStoredMinMaxSize();
		if (this._minSizeDip || this._maxSizeDip) {
			this._attachScaleWatcher();
		} else {
			this._detachScaleWatcher();
		}
	}

	private _applyStoredMinMaxSize(): void {
		if (this._surfaceGone || !this._window) {
			return;
		}
		applyMinMaxSizeNative(this._window, this._getOverlappedPresenter(), this._getWindowScale(), this._minSizeDip?.width ?? null, this._minSizeDip?.height ?? null, this._maxSizeDip?.width ?? null, this._maxSizeDip?.height ?? null);
	}

	setMinSize(width: number | null, height: number | null): void {
		this._setSizeBounds('min', width, height);
	}

	setMaxSize(width: number | null, height: number | null): void {
		this._setSizeBounds('max', width, height);
	}

	setCustomTitleBar(enabled: boolean, options?: WindowCustomTitleBarOptions): boolean {
		if (this._surfaceGone || !this._window) {
			return false;
		}
		const result = setCustomTitleBarNative(this._window, this._getAppWindow(), enabled, options);
		if (!result.applied) {
			return false;
		}
		this._hasCustomTitleBarColors = enabled ? result.hasCustomButtonColors : false;
		if (!enabled && getAutoSystemAppearanceChanged()) {
			const appearance = this.systemAppearance();
			if (appearance) {
				setWindowTitleBarAppearance(this._window, appearance);
			}
		}
		return true;
	}

	setDragRegions(dragRects: WindowRect[], passthroughRects?: WindowRect[], maximizeRects?: WindowRect[]): boolean {
		if (this._surfaceGone || !this._window) {
			return false;
		}
		return setDragRegionsNative(this._window, this._getAppWindow(), this._getWindowScale(), dragRects, passthroughRects, maximizeRects);
	}

	setIcon(iconPath: string): boolean {
		if (this._surfaceGone || !this._window) {
			return false;
		}
		return setWindowIconNative(this._window, this._getAppWindow(), iconPath);
	}

	// --- Platform getters ---

	// A closed Window throws on access, so report the last values.

	protected _getOrientation(): 'portrait' | 'landscape' | 'unknown' {
		if (this._surfaceGone) {
			return this._orientation ?? 'unknown';
		}
		return getWindowOrientation(this._window);
	}

	protected _getSystemAppearance(): 'light' | 'dark' | null {
		if (this._surfaceGone) {
			return this._systemAppearance ?? null;
		}
		return getWindowSystemAppearance(this._window);
	}

	protected _getLayoutDirection(): CoreTypes.LayoutDirectionType | null {
		if (this._surfaceGone) {
			return this._layoutDirection ?? null;
		}
		return getWindowLayoutDirection(this._window);
	}

	protected _onDestroy(): void {
		this._detachNativeEvents();
		super._onDestroy();
		this._contentView = null;
		if (this._window) {
			releaseWindow(this._window);
		}
		this._window = null;
	}
}
