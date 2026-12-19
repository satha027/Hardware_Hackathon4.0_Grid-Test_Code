<script>
	import { onMount, onDestroy } from 'svelte';
	import { DEMO_BOARDS } from '#lib/data/gridtest.js';
	import { MATRIX_PINS, getMatrixPin } from '#lib/data/matrixPinMap.js';
	import {
		Layers,
		FileCode2,
		Compass,
		Box,
		Activity,
		Play,
		Square,
		ShieldCheck,
		RefreshCw,
		AlertTriangle,
		CheckCircle2,
		XCircle
	} from '@lucide/svelte';

	// Preset selection (defaults to the user's real 5-net perfboard)
	let selectedPresetId = $state(DEMO_BOARDS[0].id);
	let activePreset = $derived(DEMO_BOARDS.find((b) => b.id === selectedPresetId) ?? DEMO_BOARDS[0]);
	let expectedNets = $derived(activePreset.nets.filter((n) => n.pins.length >= 2));

	/** @type {'fast' | 'full'} */
	let scanMode = $state('fast');

	// WebSocket state
	/** @type {WebSocket | null} */
	let ws = null;
	/** @type {'disconnected' | 'connecting' | 'connected' | 'error'} */
	let wsState = $state('disconnected');
	let wsUrl = $state('ws://localhost:8768');

	/** @type {{ board_id: number, role: string, ip: string, fw: string }[]} */
	let onlineBoards = $state([]);
	/** @type {{ idx: number, name: string, addr: string, ok: boolean }[]} */
	let i2cExpanders = $state([
		{ idx: 1, name: 'H1', addr: '0x26', ok: false },
		{ idx: 2, name: 'H2', addr: '0x25', ok: false },
		{ idx: 0, name: 'H3', addr: '0x27', ok: false }
	]);

	// Scan & live probe states
	let isBusy = $state(false);
	let progressDone = $state(0);
	let progressTotal = $state(0);
	let activeDrivePin = $state(0);
	/** @type {number[]} */
	let activeFollowers = $state([]);
	/** @type {number[]} */
	let stuckLowPins = $state([]);
	/** @type {number | null} */
	let selectedPin = $state(null);
	let selectedMeta = $derived(selectedPin !== null ? getMatrixPin(selectedPin) ?? null : null);

	/** @type {{
	 *   overall: 'PASS' | 'FAIL' | 'INCOMPLETE' | 'ABORTED',
	 *   durationMs: number,
	 *   netResults: { name: string, pins: number[], status: string, missingPairs: [number, number][], extraPins: number[], unreachablePins: number[] }[],
	 *   opens: { pinA: number, pinB: number, netA: string, netB: string }[],
	 *   shorts: { pinA: number, pinB: number, netA: string, netB: string }[],
	 *   stuckLowPins: number[]
	 * } | null} */
	let testResult = $state(null);
	/** @type {string} */
	let statusText = $state('Ready — click any pad to probe live, or run Nail Check / Live Test');
	/** @type {{ ts: string, dir: 'tx' | 'rx' | 'sys', line: string }[]} */
	let logs = $state([]);

	let stuckSet = $derived(new Set(stuckLowPins));
	let followerSet = $derived(new Set(activeFollowers));
	let openPinSet = $derived.by(() => {
		const s = new Set();
		for (const o of testResult?.opens ?? []) {
			s.add(o.pinA);
			s.add(o.pinB);
		}
		return s;
	});
	let shortPinSet = $derived.by(() => {
		const s = new Set();
		for (const sh of testResult?.shorts ?? []) {
			s.add(sh.pinA);
			s.add(sh.pinB);
		}
		return s;
	});
	let expectedNetByPin = $derived.by(() => {
		/** @type {Map<number, { name: string, color: string }>} */
		const map = new Map();
		for (const net of expectedNets) {
			for (const p of net.pins) map.set(p, { name: net.name, color: net.color });
		}
		return map;
	});

	/**
	 * @param {string} line
	 * @param {'tx' | 'rx' | 'sys'} dir
	 */
	function addLog(line, dir = 'sys') {
		const ts = new Date().toLocaleTimeString([], { hour12: false });
		logs = [{ ts, dir, line }, ...logs].slice(0, 60);
	}

	/** @param {Record<string, unknown>} payload */
	function send(payload) {
		if (!ws || ws.readyState !== WebSocket.OPEN) return false;
		const line = JSON.stringify(payload);
		ws.send(line + '\n');
		addLog(line, 'tx');
		return true;
	}

	/** @param {import('#lib/data/matrixPinMap.js').MatrixPinEntry} m */
	function isOnline(m) {
		if (!onlineBoards.some((b) => b.board_id === m.boardId)) return false;
		if (m.kind === 'i2c' && m.expander !== undefined) {
			const ex = i2cExpanders.find((e) => e.idx === m.expander);
			if (ex && !ex.ok) return false;
		}
		return true;
	}

	/** @param {string} raw */
	function handleMessage(raw) {
		for (const part of raw.split(/\r?\n/)) {
			const line = part.trim();
			if (!line) continue;
			try {
				const msg = JSON.parse(line);
				if (msg.type === 'BOARDS_STATUS' && Array.isArray(msg.boards)) {
					onlineBoards = msg.boards;
					continue;
				}
				if (msg.type === 'I2C_SCAN' && Array.isArray(msg.expanders)) {
					// Order as H1, H2, H3 for display
					const order = [1, 2, 0];
					i2cExpanders = order.map((idx) => msg.expanders.find((/** @type {any} */ e) => e.idx === idx)).filter(Boolean);
					addLog(`I2C scan: ${i2cExpanders.map((e) => `${e.name}@${e.addr}=${e.ok ? 'OK' : 'NO'}`).join('  ')}`, 'rx');
					continue;
				}
				if (msg.type === 'OPEN_AIR_RESULT') {
					isBusy = false;
					stuckLowPins = Array.isArray(msg.stuckLowPins) ? msg.stuckLowPins : [];
					activeDrivePin = 0;
					activeFollowers = [];
					const offline = Array.isArray(msg.offlineBoards) ? msg.offlineBoards : [];
					if (stuckLowPins.length === 0) {
						statusText = `Nail check OK — 0 stuck-low pins${offline.length ? ` (offline: ${offline.map((b) => `U${b}`).join(', ')})` : ''}`;
					} else {
						statusText = `Stuck LOW detected on ${stuckLowPins.length} pin(s): ${stuckLowPins.map((p) => getMatrixPin(p)?.coord ?? p).join(', ')}`;
					}
					addLog(statusText, 'rx');
					continue;
				}
				if (msg.type === 'PIN_PROBE_RESULT') {
					isBusy = false;
					activeDrivePin = msg.ok ? Number(msg.pin) : 0;
					activeFollowers = Array.isArray(msg.followers) ? msg.followers : [];
					const meta = getMatrixPin(Number(msg.pin));
					if (!msg.ok) {
						statusText = `Probe failed: ${msg.error ?? 'Board offline'}`;
					} else if (activeFollowers.length === 0) {
						statusText = `${meta?.coord ?? msg.pin} (${meta?.ownerLabel ?? ''}) — isolated (no connected pads)`;
					} else {
						statusText = `${meta?.coord ?? msg.pin} connected to: ${activeFollowers.map((p) => `${getMatrixPin(p)?.coord ?? p} (${p})`).join(', ')}`;
					}
					addLog(statusText, 'rx');
					continue;
				}
				if (msg.type === 'TEST_PROGRESS') {
					progressDone = Number(msg.done ?? 0);
					progressTotal = Number(msg.total ?? 0);
					activeDrivePin = Number(msg.pin ?? 0);
					activeFollowers = Array.isArray(msg.followers) ? msg.followers : [];
					statusText = `Scanning ${progressDone}/${progressTotal} (${getMatrixPin(activeDrivePin)?.coord ?? activeDrivePin})…`;
					continue;
				}
				if (msg.type === 'PCB_TEST_RESULT') {
					isBusy = false;
					activeDrivePin = 0;
					activeFollowers = [];
					stuckLowPins = Array.isArray(msg.stuckLowPins) ? msg.stuckLowPins : [];
					testResult = {
						overall: msg.overall,
						durationMs: Number(msg.durationMs ?? 0),
						netResults: Array.isArray(msg.netResults) ? msg.netResults : [],
						opens: Array.isArray(msg.opens) ? msg.opens : [],
						shorts: Array.isArray(msg.shorts) ? msg.shorts : [],
						stuckLowPins
					};
					statusText = `Test ${msg.overall} in ${(Number(msg.durationMs ?? 0) / 1000).toFixed(2)} s · ${testResult.opens.length} open · ${testResult.shorts.length} short`;
					addLog(statusText, 'rx');
					continue;
				}
				if (msg.msg) addLog(String(msg.msg), 'rx');
			} catch {
				addLog(line, 'rx');
			}
		}
	}

	function connectWs() {
		disconnectWs();
		wsState = 'connecting';
		try {
			const sock = new WebSocket(wsUrl);
			ws = sock;
			sock.onopen = () => {
				wsState = 'connected';
				addLog(`Connected to ${wsUrl}`, 'sys');
				send({ cmd: 'HELLO', client: 'gridtest-pcb-test' });
				send({ cmd: 'SCAN_I2C' });
			};
			sock.onmessage = (ev) => {
				if (typeof ev.data === 'string') handleMessage(ev.data);
			};
			sock.onerror = () => {
				wsState = 'error';
				addLog(`WebSocket error (${wsUrl})`, 'sys');
			};
			sock.onclose = () => {
				if (ws === sock) {
					ws = null;
					onlineBoards = [];
					if (wsState !== 'error') wsState = 'disconnected';
				}
			};
		} catch (err) {
			wsState = 'error';
			addLog(String(err), 'sys');
		}
	}

	function disconnectWs() {
		if (ws) {
			const s = ws;
			ws = null;
			s.close();
		}
	}

	function runNailCheck() {
		if (wsState !== 'connected' || isBusy) return;
		isBusy = true;
		testResult = null;
		statusText = 'Running open-air nail check (all 64 pins HIGH?)…';
		send({ cmd: 'CHECK_OPEN_AIR' });
	}

	function runLiveTest() {
		if (wsState !== 'connected' || isBusy) return;
		isBusy = true;
		progressDone = 0;
		progressTotal = scanMode === 'full' ? 64 : expectedNets.reduce((a, n) => a + n.pins.length, 0);
		testResult = null;
		stuckLowPins = [];
		activeFollowers = [];
		statusText = `Starting live ${scanMode === 'full' ? '64-pin' : 'net-pin'} PCB test…`;
		send({
			cmd: 'RUN_PCB_TEST',
			preset_id: activePreset.id,
			mode: scanMode,
			expected_nets: expectedNets.map((n) => ({ name: n.name, pins: n.pins }))
		});
	}

	function stopTest() {
		send({ cmd: 'STOP_TEST' });
		isBusy = false;
		activeDrivePin = 0;
		activeFollowers = [];
		statusText = 'Stopped — all pins released';
	}

	/** @param {number} pin */
	function probePin(pin) {
		selectedPin = pin;
		if (wsState !== 'connected' || isBusy) return;
		isBusy = true;
		statusText = `Probing ${getMatrixPin(pin)?.coord ?? pin} (pin ${pin})…`;
		send({ cmd: 'PING_PIN', pin });
	}

	/** @param {number} pin */
	function fmtPin(pin) {
		const m = getMatrixPin(pin);
		return m ? `${m.coord} (${pin})` : `P${pin}`;
	}

	onMount(() => {
		const host = typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
		wsUrl = `ws://${host}:8768`;
		connectWs();
	});

	onDestroy(() => {
		disconnectWs();
	});
</script>

<svelte:head>
	<title>GridTest — Live PCB Test</title>
</svelte:head>

<div class="flex min-h-screen flex-col bg-[#f4f6f5] text-[#111613]">
	<!-- Header -->
	<header class="sticky top-0 z-30 border-b border-[#dfe4e1] bg-white">
		<div class="mx-auto flex h-13 max-w-360 items-center justify-between gap-3 px-4 sm:px-6">
			<div class="flex items-center gap-4">
				<a href="/" class="flex shrink-0 items-center gap-2">
					<div class="flex h-7 w-7 items-center justify-center rounded-md bg-[#111613] text-[#4ade80]">
						<Layers class="h-3.5 w-3.5" />
					</div>
					<span class="text-sm font-bold tracking-tight text-[#111613]">GridTest</span>
				</a>

				<nav class="hidden items-center gap-0.5 rounded-md border border-[#dfe4e1] bg-[#f4f6f5] p-0.5 text-xs font-medium sm:flex">
					<a href="/" class="rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">Dashboard</a>
					<a href="/gerber" class="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
						<FileCode2 class="h-3.5 w-3.5" />
						Gerber
					</a>
					<a href="/simulator" class="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
						<Compass class="h-3.5 w-3.5" />
						Simulator
					</a>
					<a href="/3d" class="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
						<Box class="h-3.5 w-3.5" />
						3D CAD
					</a>
					<a href="/test" class="inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[#111613] shadow-2xs">
						<Activity class="h-3.5 w-3.5 text-[#16a34a]" />
						Live Test
					</a>
				</nav>
			</div>

			<div class="flex items-center gap-2">
				<span
					class="inline-flex items-center gap-1.5 font-mono text-[11px] {wsState === 'connected'
						? 'text-[#15803d]'
						: wsState === 'error'
							? 'text-[#dc2626]'
							: 'text-[#647069]'}"
				>
					<span
						class="h-1.5 w-1.5 rounded-full {wsState === 'connected'
							? 'bg-[#16a34a]'
							: wsState === 'error'
								? 'bg-[#dc2626]'
								: 'bg-[#9aa59e]'}"
					></span>
					{wsState === 'connected' ? `Bridge live · ${onlineBoards.length}/3` : wsState}
				</span>

				<button
					type="button"
					onclick={connectWs}
					class="inline-flex items-center gap-1 rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1 text-xs font-medium text-[#111613] hover:bg-[#f4f6f5] cursor-pointer"
				>
					<RefreshCw class="h-3 w-3 text-[#525c56]" />
					Reconnect
				</button>
			</div>
		</div>
	</header>

	<main class="mx-auto grid w-full max-w-360 flex-1 grid-cols-1 gap-4 p-4 sm:p-6 lg:grid-cols-12">
		<!-- Left: 8x8 Live Matrix -->
		<section class="flex flex-col gap-3 rounded-lg border border-[#dfe4e1] bg-white p-4 lg:col-span-7">
			<!-- Toolbar -->
			<div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#ecefef] pb-3">
				<div class="flex flex-wrap items-center gap-2">
					<select
						bind:value={selectedPresetId}
						onchange={() => {
							testResult = null;
							activeDrivePin = 0;
							activeFollowers = [];
						}}
						class="rounded-md border border-[#dfe4e1] bg-[#f8f9f8] px-2.5 py-1.5 text-xs font-semibold text-[#111613] focus:border-[#111613] focus:outline-none cursor-pointer"
					>
						{#each DEMO_BOARDS as b}
							<option value={b.id}>{b.name}</option>
						{/each}
					</select>

					<div class="inline-flex overflow-hidden rounded-md border border-[#dfe4e1] bg-[#f4f6f5] p-0.5 text-[11px] font-medium">
						<button
							type="button"
							onclick={() => (scanMode = 'fast')}
							class="rounded px-2 py-1 transition cursor-pointer {scanMode === 'fast' ? 'bg-white text-[#111613] shadow-2xs' : 'text-[#525c56]'}"
						>
							Net Pins
						</button>
						<button
							type="button"
							onclick={() => (scanMode = 'full')}
							class="rounded px-2 py-1 transition cursor-pointer {scanMode === 'full' ? 'bg-white text-[#111613] shadow-2xs' : 'text-[#525c56]'}"
						>
							All 64
						</button>
					</div>
				</div>

				<div class="flex flex-wrap items-center gap-1.5">
					<button
						type="button"
						disabled={wsState !== 'connected' || isBusy}
						onclick={runNailCheck}
						class="inline-flex items-center gap-1.5 rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111613] hover:bg-[#f4f6f5] disabled:opacity-40 cursor-pointer"
					>
						<ShieldCheck class="h-3.5 w-3.5 text-[#16a34a]" />
						Nail Check
					</button>

					{#if isBusy}
						<button
							type="button"
							onclick={stopTest}
							class="inline-flex items-center gap-1.5 rounded-md bg-[#dc2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b91c1c] cursor-pointer"
						>
							<Square class="h-3 w-3 fill-current" />
							Stop
						</button>
					{:else}
						<button
							type="button"
							disabled={wsState !== 'connected'}
							onclick={runLiveTest}
							class="inline-flex items-center gap-1.5 rounded-md bg-[#16a34a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803d] disabled:opacity-40 cursor-pointer"
						>
							<Play class="h-3 w-3 fill-current" />
							Run Live Test
						</button>
					{/if}
				</div>
			</div>

			<!-- Status Line + Progress -->
			<div class="space-y-1.5">
				<div class="font-mono text-[11px] text-[#525c56]">{statusText}</div>
				{#if isBusy && progressTotal > 0}
					<div class="h-1 w-full overflow-hidden rounded-full bg-[#e6ebe8]">
						<div
							class="h-full bg-[#16a34a] transition-all duration-100"
							style={`width: ${Math.min(100, (progressDone / progressTotal) * 100)}%`}
						></div>
					</div>
				{/if}
			</div>

			<!-- 8x8 Grid -->
			<div class="grid grid-cols-8 gap-1.5">
				{#each MATRIX_PINS as m}
					{@const net = expectedNetByPin.get(m.pin)}
					{@const online = isOnline(m)}
					{@const isDriving = activeDrivePin === m.pin}
					{@const isFollower = followerSet.has(m.pin)}
					{@const isStuck = stuckSet.has(m.pin)}
					{@const isShort = shortPinSet.has(m.pin)}
					{@const isOpen = openPinSet.has(m.pin)}
					<button
						type="button"
						onclick={() => probePin(m.pin)}
						class="relative flex aspect-square flex-col items-center justify-center rounded-md border p-1 text-center transition cursor-pointer {isDriving
							? 'border-[#111613] bg-[#111613] text-white'
							: isShort
								? 'border-[#dc2626] bg-[#fef2f2] text-[#b91c1c]'
								: isStuck
									? 'border-[#dc2626] bg-[#fee2e2] text-[#991b1b]'
									: isFollower
										? 'border-[#16a34a] bg-[#dcfce7] text-[#14532d]'
										: isOpen
											? 'border-dashed border-[#dc2626] bg-[#fff5f5] text-[#b91c1c]'
											: selectedPin === m.pin
												? 'border-[#111613] bg-[#f4f6f5] text-[#111613]'
												: online
													? 'border-[#dfe4e1] bg-[#fbfcfb] text-[#111613] hover:border-[#111613]'
													: 'border-[#ecefef] bg-[#f6f7f6] text-[#9aa59e]'}"
						title={`${m.coord} · Pin ${m.pin} · ${m.ownerLabel} (${m.raw})`}
					>
						{#if net && !isDriving}
							<span
								class="absolute top-1 right-1 h-1.5 w-1.5 rounded-full"
								style={`background-color: ${net.color}`}
							></span>
						{/if}
						<span class="font-mono text-[10px] font-bold leading-none">{m.coord}</span>
						<span class="mt-0.5 truncate font-mono text-[9px] opacity-75">{m.ownerLabel}</span>
					</button>
				{/each}
			</div>

			<!-- Legend + Selected Pin -->
			<div class="flex flex-wrap items-center justify-between gap-2 border-t border-[#ecefef] pt-2.5 text-[11px] text-[#525c56]">
				<div class="flex flex-wrap items-center gap-3">
					<span class="inline-flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-[#111613]"></span>Driving LOW</span>
					<span class="inline-flex items-center gap-1"><span class="h-2 w-2 rounded-sm border border-[#16a34a] bg-[#dcfce7]"></span>Connected</span>
					<span class="inline-flex items-center gap-1"><span class="h-2 w-2 rounded-sm border border-dashed border-[#dc2626] bg-[#fff5f5]"></span>Open</span>
					<span class="inline-flex items-center gap-1"><span class="h-2 w-2 rounded-sm border border-[#dc2626] bg-[#fee2e2]"></span>Short / Stuck</span>
				</div>
				{#if selectedMeta}
					<div class="font-mono text-[10px] text-[#111613]">
						{selectedMeta.coord} · Pin {selectedMeta.pin} · <strong>{selectedMeta.ownerLabel}</strong>
						{#if selectedMeta.kind === 'i2c'}
							({selectedMeta.expanderAddr} P{selectedMeta.i2cBit})
						{/if}
					</div>
				{/if}
			</div>
		</section>

		<!-- Right: Hardware, Results & Log -->
		<aside class="flex flex-col gap-4 lg:col-span-5">
			<!-- Verdict -->
			<div class="rounded-lg border border-[#dfe4e1] bg-white p-4">
				<div class="flex items-center justify-between gap-2">
					<span class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
						Test Result
					</span>
					{#if testResult}
						<span class="font-mono text-[11px] text-[#647069]">
							{(testResult.durationMs / 1000).toFixed(2)} s
						</span>
					{/if}
				</div>

				{#if !testResult}
					<div class="mt-2 text-sm font-medium text-[#525c56]">No scan run yet.</div>
					<p class="mt-0.5 text-xs text-[#647069]">
						Run <strong>Nail Check</strong> in open air first to confirm all 64 pins idle HIGH and I2C expanders respond, then lower Z and click <strong>Run Live Test</strong>.
					</p>
				{:else}
					<div class="mt-2 flex items-center gap-2">
						{#if testResult.overall === 'PASS'}
							<CheckCircle2 class="h-5 w-5 text-[#16a34a]" />
							<span class="text-lg font-bold text-[#15803d]">PASS</span>
						{:else if testResult.overall === 'FAIL'}
							<XCircle class="h-5 w-5 text-[#dc2626]" />
							<span class="text-lg font-bold text-[#dc2626]">FAIL</span>
						{:else}
							<AlertTriangle class="h-5 w-5 text-[#525c56]" />
							<span class="text-lg font-bold text-[#111613]">{testResult.overall}</span>
						{/if}
						<span class="ml-auto font-mono text-xs text-[#525c56]">
							{testResult.opens.length} open · {testResult.shorts.length} short · {testResult.stuckLowPins.length} stuck
						</span>
					</div>
				{/if}
			</div>

			<!-- Hardware Readiness -->
			<div class="rounded-lg border border-[#dfe4e1] bg-white p-4">
				<div class="mb-2.5 flex items-center justify-between">
					<span class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
						Hardware Channels
					</span>
					<button
						type="button"
						disabled={wsState !== 'connected'}
						onclick={() => send({ cmd: 'SCAN_I2C' })}
						class="rounded border border-[#dfe4e1] bg-[#f8f9f8] px-2 py-0.5 font-mono text-[10px] font-medium text-[#525c56] hover:border-[#111613] hover:text-[#111613] disabled:opacity-40 cursor-pointer"
					>
						Scan I2C
					</button>
				</div>

				<div class="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
					{#each [1, 2, 3] as bid}
						{@const b = onlineBoards.find((x) => x.board_id === bid)}
						<div class="flex items-center justify-between rounded border px-2 py-1.5 {b ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#15803d]' : 'border-[#ecefef] bg-[#f8f9f8] text-[#647069]'}">
							<span class="font-bold">U{bid}</span>
							<span>{b ? 'ON' : 'OFF'}</span>
						</div>
					{/each}
					{#each i2cExpanders as ex}
						<div class="flex items-center justify-between rounded border px-2 py-1.5 {ex.ok ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#15803d]' : 'border-[#ecefef] bg-[#f8f9f8] text-[#647069]'}">
							<span class="font-bold">{ex.name} {ex.addr}</span>
							<span>{ex.ok ? 'OK' : 'NO'}</span>
						</div>
					{/each}
				</div>
			</div>

			<!-- Expected Nets Breakdown -->
			<div class="rounded-lg border border-[#dfe4e1] bg-white p-4">
				<div class="mb-2 font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
					Expected Nets ({expectedNets.length})
				</div>
				<div class="divide-y divide-[#ecefef] text-xs">
					{#each expectedNets as net}
						{@const res = testResult?.netResults.find((r) => r.name === net.name)}
						<div class="flex items-center justify-between gap-2 py-2">
							<div class="min-w-0">
								<div class="flex items-center gap-1.5 font-semibold text-[#111613]">
									<span class="h-2 w-2 shrink-0 rounded-full" style={`background-color: ${net.color}`}></span>
									<span class="truncate">{net.name}</span>
								</div>
								<div class="truncate font-mono text-[10px] text-[#647069]">
									{net.pins.map(fmtPin).join(' ↔ ')}
								</div>
							</div>
							<span
								class="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold {res?.status === 'PASS'
									? 'bg-[#dcfce7] text-[#15803d]'
									: res?.status === 'OPEN' || res?.status === 'SHORT'
										? 'bg-[#fee2e2] text-[#dc2626]'
										: 'bg-[#f4f6f5] text-[#647069]'}"
							>
								{res?.status ?? 'PENDING'}
							</span>
						</div>
					{/each}
				</div>

				{#if testResult && testResult.shorts.length > 0}
					<div class="mt-3 border-t border-[#ecefef] pt-2.5">
						<div class="mb-1 font-mono text-[10px] font-semibold text-[#dc2626] uppercase">
							Unexpected Shorts
						</div>
						<div class="space-y-1 font-mono text-[10px] text-[#991b1b]">
							{#each testResult.shorts as sh}
								<div>{fmtPin(sh.pinA)} [{sh.netA}] ↔ {fmtPin(sh.pinB)} [{sh.netB}]</div>
							{/each}
						</div>
					</div>
				{/if}
			</div>

			<!-- Live Log -->
			<div class="flex flex-col gap-2 rounded-lg border border-[#dfe4e1] bg-white p-4">
				<div class="flex items-center justify-between">
					<span class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
						Scan Log
					</span>
					<button type="button" onclick={() => (logs = [])} class="text-[11px] text-[#647069] hover:text-[#111613] cursor-pointer">
						Clear
					</button>
				</div>
				<div class="max-h-40 space-y-1 overflow-y-auto rounded-md bg-[#111613] p-2.5 font-mono text-[10px] leading-relaxed text-[#d7dfd9]">
					{#if logs.length === 0}
						<div class="text-[#728077]">Waiting for scan activity…</div>
					{:else}
						{#each logs as entry}
							<div class="break-all">
								<span class="text-[#69776f]">{entry.ts}</span>
								<span class="mx-1 font-bold {entry.dir === 'tx' ? 'text-[#4ade80]' : entry.dir === 'rx' ? 'text-[#f87171]' : 'text-[#9aa59e]'}">
									{entry.dir.toUpperCase()}
								</span>
								<span>{entry.line}</span>
							</div>
						{/each}
					{/if}
				</div>
			</div>
		</aside>
	</main>
</div>
