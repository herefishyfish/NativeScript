export * from './web-view-common';

import { WebViewBase } from './web-view-common';

// WebView2 is not WinRT-activatable in this WinAppSDK build: `new WebView2()` throws E_NOTIMPL.
// Create via XamlReader instead; attempt `new` only until first failure, then go straight to XamlReader.
let _webView2Activatable: boolean | undefined;
function createWebView2(): Microsoft.UI.Xaml.Controls.WebView2 {
	if (_webView2Activatable !== false) {
		try {
			const wv = new Microsoft.UI.Xaml.Controls.WebView2();
			_webView2Activatable = true;
			return wv;
		} catch (_e) {
			_webView2Activatable = false;
		}
	}
	return Microsoft.UI.Xaml.Markup.XamlReader.Load('<WebView2 xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" />') as Microsoft.UI.Xaml.Controls.WebView2;
}

export class WebView extends WebViewBase {
	nativeViewProtected: Microsoft.UI.Xaml.Controls.WebView2;
	private _windows: Microsoft.UI.Xaml.Controls.WebView2;

	// Nav APIs are unusable until EnsureCoreWebView2Async() resolves; queue ops until then.
	private _ready = false;
	private _pending: Array<() => void> = [];
	private _currentUrl = '';
	private _disposeGen = 0;
	private _navigationStartingDelegate: any = null;
	private _navigationCompletedDelegate: any = null;

	constructor() {
		super();
	}

	public createNativeView() {
		this._windows = createWebView2();
		return this._windows;
	}

	initNativeView(): void {
		super.initNativeView();

		const nativeView = this.nativeViewProtected as any;
		const ref = new WeakRef(this);

		this._navigationStartingDelegate = NSWinRT.asDelegate(
			'Windows.Foundation.TypedEventHandler`2<Microsoft.UI.Xaml.Controls.WebView2,Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs>',
			(_sender: any, args: any) => {
				const owner = ref.deref();
				if (!owner) {
					return;
				}
				const url = args?.Uri ?? owner._currentUrl;
				owner._currentUrl = url;
				owner._onLoadStarted(url, undefined);
			}
		);
		nativeView.NavigationStarting = this._navigationStartingDelegate;

		this._navigationCompletedDelegate = NSWinRT.asDelegate(
			'Windows.Foundation.TypedEventHandler`2<Microsoft.UI.Xaml.Controls.WebView2,Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs>',
			(_sender: any, args: any) => {
				const owner = ref.deref();
				if (!owner) {
					return;
				}
				const success = args?.IsSuccess !== false;
				owner._onLoadFinished(owner._currentUrl, success ? undefined : String(args?.WebErrorStatus ?? 'navigation failed'));
			}
		);
		nativeView.NavigationCompleted = this._navigationCompletedDelegate;

		const initGen = this._disposeGen;
		NSWinRT.toPromise(this._windows.EnsureCoreWebView2Async())
			.then(() => {
				const owner = ref.deref();
				if (!owner || owner._disposeGen !== initGen || owner.nativeViewProtected !== nativeView) {
					return;
				}
				owner._ready = true;
				const pending = owner._pending;
				owner._pending = [];
				for (const op of pending) {
					try {
						op();
					} catch (_e) {}
				}
			})
			.catch(() => {});
	}

	disposeNativeView(): void {
		this._disposeGen += 1;
		const nativeView = this.nativeViewProtected as any;
		if (nativeView) {
			try { nativeView.NavigationStarting = null; } catch (_e) {}
			try { nativeView.NavigationCompleted = null; } catch (_e) {}
			try { nativeView.Close?.(); } catch (_e) {}
		}
		this._windows = null as any;
		this._navigationStartingDelegate = null;
		this._navigationCompletedDelegate = null;
		this._pending = [];
		this._ready = false;
		super.disposeNativeView();
	}

	get windows(): Microsoft.UI.Xaml.Controls.WebView2 {
		return this._windows;
	}

	private _run(op: () => void): void {
		if (this._ready) {
			op();
		} else {
			this._pending.push(op);
		}
	}

	public _loadUrl(src: string): void {
		// knownFolders.currentApp().path is a Windows backslash path, so web-view-common builds a
		// file:// URI containing backslashes that encodeURI turns into %5C: WebView2 can't resolve
		// it. Normalise back/encoded-back slashes to forward slashes for local file URIs.
		if (/^file:/i.test(src)) {
			src = src.replace(/%5C/gi, '/').replace(/\\/g, '/');
		}
		this._currentUrl = src;
		this._run(() => {
			try {
				this.nativeViewProtected.Source = new Windows.Foundation.Uri(src);
			} catch (_e) {}
		});
	}

	public _loadData(src: string): void {
		this._run(() => this.nativeViewProtected.NavigateToString(src));
	}

	public stopLoading(): void {
		this._run(() => {
			try { (this.nativeViewProtected as any).CoreWebView2?.Stop?.(); } catch (_e) {}
		});
	}

	get canGoBack(): boolean {
		return this._ready ? this.nativeViewProtected.CanGoBack : false;
	}
	get canGoForward(): boolean {
		return this._ready ? this.nativeViewProtected.CanGoForward : false;
	}
	goBack(): void {
		this._run(() => this.nativeViewProtected.GoBack());
	}
	goForward(): void {
		this._run(() => this.nativeViewProtected.GoForward());
	}
	reload(): void {
		this._run(() => this.nativeViewProtected.Reload());
	}
}
