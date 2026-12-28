import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/styling/font', () => ({
	windows: {
		triggerFontScan: vi.fn(),
	},
}));

function makeNativeWindowStub() {
	const stub: any = {
		Activated: null,
		VisibilityChanged: null,
		SizeChanged: null,
		Closed: null,
		Content: null,
		Title: '',
		Bounds: { Width: 1000, Height: 650 },
		Activate: vi.fn(),
		Close: vi.fn(() => {
			if (typeof stub.Closed === 'function') {
				stub.Closed();
			}
		}),
	};
	return stub;
}

interface SetupOptions {
	appHost?: Record<string, unknown>;
	currentApp?: Record<string, unknown>;
	sendExitSupportedEvent?: boolean;
	windowCount?: number;
}

async function setupApp(opts: SetupOptions = {}) {
	if (opts.appHost !== undefined) {
		(globalThis as any).NativeScriptHost = { AppHost: opts.appHost };
	} else {
		delete (globalThis as any).NativeScriptHost;
	}

	(globalThis as any).Microsoft = {
		UI: {
			Xaml: {
				Application: { Current: opts.currentApp ?? {} },
				WindowActivationState: { Deactivated: 0 },
				ElementTheme: { Light: 1, Dark: 2 },
				ApplicationTheme: { Light: 0, Dark: 1 },
				FlowDirection: { RightToLeft: 1 },
			},
		},
	};

	const { WindowsApplication } = await import('./application.windows');
	const { WindowsNativeWindow } = await import('../native-window/native-window.windows');

	const app = new WindowsApplication();
	if (opts.sendExitSupportedEvent) {
		(app as any).setupLifecycleEvents();
		(globalThis as any).__nsOnAppEvent(7, undefined);
	}

	const count = opts.windowCount ?? 1;
	const windows = Array.from({ length: count }, (_, i) => {
		const win = new WindowsNativeWindow(makeNativeWindowStub(), `w${i}`, i === 0);
		win._attachNativeEvents((app as any)._windowLifecycle);
		app._registerWindow(win);
		return win;
	});

	return { app, windows };
}

describe('WindowsApplication host shutdown', () => {
	const originalMicrosoft = (globalThis as any).Microsoft;
	const originalWindows = (globalThis as any).Windows;
	const originalNSWinRT = (globalThis as any).NSWinRT;
	const originalNativeScriptHost = (globalThis as any).NativeScriptHost;
	const originalOnAppEvent = (globalThis as any).__nsOnAppEvent;

	beforeEach(() => {
		vi.resetModules();
		delete (globalThis as any).NativeScriptHost;
		(globalThis as any).NSWinRT = {
			asDelegate: (fnOrSig: any, maybeFn?: any) => (typeof fnOrSig === 'function' ? fnOrSig : maybeFn),
		};
		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					get Current() {
						throw new Error('unpackaged');
					},
				},
			},
			UI: {
				ViewManagement: {
					UISettings: class {},
				},
			},
		};
	});

	afterEach(() => {
		if (originalMicrosoft === undefined) delete (globalThis as any).Microsoft;
		else (globalThis as any).Microsoft = originalMicrosoft;
		if (originalWindows === undefined) delete (globalThis as any).Windows;
		else (globalThis as any).Windows = originalWindows;
		if (originalNSWinRT === undefined) delete (globalThis as any).NSWinRT;
		else (globalThis as any).NSWinRT = originalNSWinRT;
		if (originalNativeScriptHost === undefined) delete (globalThis as any).NativeScriptHost;
		else (globalThis as any).NativeScriptHost = originalNativeScriptHost;
		if (originalOnAppEvent === undefined) delete (globalThis as any).__nsOnAppEvent;
		else (globalThis as any).__nsOnAppEvent = originalOnAppEvent;
		vi.restoreAllMocks();
	});

	it.each([
		{
			name: 'prefers NativeScriptHost.AppHost.RequestShutdown() even without ExitSupported event',
			useHostRequest: true,
			useAppRequest: true,
			hostExitSupported: true,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 1, appReq: 0, exit: 0 },
		},
		{
			name: 'falls back to Application.Current.RequestShutdown() when AppHost is absent',
			useHostRequest: false,
			useAppRequest: true,
			hostExitSupported: undefined,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 1, exit: 0 },
		},
		{
			name: 'calls Exit() when RequestShutdown is absent and AppHost.ExitSupported is true',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: true,
			appExitSupported: undefined,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'calls Exit() when AppHost is absent and Application.Current.ExitSupported is true',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'calls Exit() when legacy AppEventKind.ExitSupported (7) was received',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: undefined,
			sendEvent: true,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'does not call Exit() on older hosts with neither RequestShutdown nor ExitSupported',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: undefined,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 0 },
		},
		{
			name: 'honors explicit NativeScriptHost.AppHost.ExitSupported === false and skips fallback Exit()',
			useHostRequest: true,
			useAppRequest: true,
			hostExitSupported: false,
			appExitSupported: true,
			sendEvent: true,
			expected: { hostReq: 0, appReq: 0, exit: 0 },
		},
	])('$name', async ({ useHostRequest, useAppRequest, hostExitSupported, appExitSupported, sendEvent, expected }) => {
		const hostReq = vi.fn();
		const appReq = vi.fn();
		const exit = vi.fn();

		const appHost =
			useHostRequest || hostExitSupported !== undefined
				? {
						...(hostExitSupported !== undefined ? { ExitSupported: hostExitSupported } : {}),
						...(useHostRequest ? { RequestShutdown: hostReq } : {}),
					}
				: undefined;

		const currentApp = {
			...(appExitSupported !== undefined ? { ExitSupported: appExitSupported } : {}),
			...(useAppRequest ? { RequestShutdown: appReq } : {}),
			Exit: exit,
		};

		const { windows } = await setupApp({ appHost, currentApp, sendExitSupportedEvent: sendEvent });
		windows[0].close();

		expect(hostReq).toHaveBeenCalledTimes(expected.hostReq);
		expect(appReq).toHaveBeenCalledTimes(expected.appReq);
		expect(exit).toHaveBeenCalledTimes(expected.exit);
	});

	it('does not shut down while another window remains open', async () => {
		const hostReq = vi.fn();
		const { windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
			windowCount: 2,
		});

		windows[0].close();
		expect(hostReq).not.toHaveBeenCalled();

		windows[1].close();
		expect(hostReq).toHaveBeenCalledTimes(1);
	});

	it('logs and does not fall through to Exit() if RequestShutdown throws', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const exit = vi.fn();
		const { windows } = await setupApp({
			appHost: {
				ExitSupported: true,
				RequestShutdown: () => {
					throw new Error('shutdown boom');
				},
			},
			currentApp: { ExitSupported: true, Exit: exit },
		});

		expect(() => windows[0].close()).not.toThrow();
		expect(exit).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('catches and logs if Application.Current.Exit() throws', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { windows } = await setupApp({
			currentApp: {
				ExitSupported: true,
				Exit: () => {
					throw new Error('exit boom');
				},
			},
		});

		expect(() => windows[0].close()).not.toThrow();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('still requests host shutdown when close or exit listeners throw', async () => {
		const hostReq = vi.fn();
		const { app, windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
		});

		windows[0].on('close', () => {
			throw new Error('close listener boom');
		});
		vi.spyOn(app, 'notifyExit').mockImplementation(() => {
			throw new Error('exit listener boom');
		});

		expect(() => windows[0].close()).toThrow(/exit listener boom/);
		expect(hostReq).toHaveBeenCalledTimes(1);
	});

	it('invokes RequestShutdown only once when a re-entrant windowClose closes the last remaining window', async () => {
		const hostReq = vi.fn();
		const { app, windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
			windowCount: 2,
		});

		const origUnregister = app._unregisterWindow.bind(app);
		vi.spyOn(app, '_unregisterWindow').mockImplementation((win) => {
			origUnregister(win);
			if (win === windows[0]) {
				windows[1].close();
			}
		});

		windows[0].close();
		expect(hostReq).toHaveBeenCalledTimes(1);
	});
});
