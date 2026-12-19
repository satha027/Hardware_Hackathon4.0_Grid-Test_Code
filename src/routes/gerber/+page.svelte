<script>
	import { onMount } from 'svelte';
	import { DEMO_BOARDS } from '#lib/data/gridtest.js';
	import { parseGerberFileOrZip, parseGerberText, tracePadConnectivity } from '#lib/utils/gerberParser.js';
	import {
		loadGerberHistory,
		loadActiveGerberId,
		saveActiveGerberId,
		saveGerberToCache,
		removeGerberFromCache,
		clearGerberCache,
		loadGerberViewport,
		saveGerberViewport
	} from '#lib/utils/gerberCache.js';
	import GerberCanvas from '#lib/components/GerberCanvas.svelte';
	import {
		ArrowLeft,
		Upload,
		Eye,
		EyeOff,
		CircleDot,
		Crosshair,
		ZoomIn,
		ZoomOut,
		RotateCcw,
		FileCode2,
		Square,
		History,
		Trash2,
		X,
		Activity,
		Compass,
		Box
	} from '@lucide/svelte';

	const SAMPLE_RS274X = `%MOMM*%
%FSLAX24Y24*%
%ADD10C,1.50*%
%ADD11R,1.65X1.65*%
%ADD12C,0.40*%
D11*
X001100Y001100D03*
X026500Y001100D03*
X051900Y001100D03*
D10*
X026500Y026500D03*
X051900Y026500D03*
X077300Y026500D03*
X039200Y039200D03*
D12*
X001100Y001100D02*
X026500Y001100D01*
X051900Y001100D01*
X026500Y026500D02*
X051900Y026500D01*
X077300Y026500D01*
M02*`;

	/** @type {import('#lib/data/gridtest.js').BoardPreset & {
	 *   rawGerberTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
	 *   outlineTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
	 *   polygons?: import('#lib/utils/gerberParser.js').GerberPolygon[],
	 *   bounds?: { widthMm: number, heightMm: number }
	 * }} */
	let activeBoard = $state(DEMO_BOARDS[0]);
	let selectedPresetId = $state(DEMO_BOARDS[0].id);

	// Layer visibility toggles
	let showPads = $state(true);
	let showCopper = $state(true);
	let showCopperFill = $state(true);
	let showDrills = $state(true);
	let showGridPins = $state(false);
	let showTrackFlow = $state(true);
	/** @type {'both' | 'top' | 'bottom'} */
	let layerView = $state('both');
	let gridSize = $state(8);
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let viewportReady = $state(false);

	/** @type {import('#lib/utils/gerberParser.js').GerberPad | null} */
	let selectedPad = $state(null);

	/** @type {HTMLInputElement | null} */
	let fileInput = $state(null);
	/** @type {GerberCanvas | null} */
	let gerberCanvasRef = $state(null);
	let statusBanner = $state('');
	/** @type {import('#lib/utils/gerberCache.js').GerberHistoryEntry[]} */
	let gerberHistory = $state([]);

	onMount(async () => {
		const vp = loadGerberViewport();
		zoom = vp.zoom;
		panX = vp.panX;
		panY = vp.panY;
		viewportReady = true;

		const cached = await loadGerberHistory();
		gerberHistory = cached;
		const lastId = loadActiveGerberId();
		if (lastId) {
			const hit = cached.find((item) => item.id === lastId);
			if (hit) {
				activeBoard = hit.board;
				selectedPresetId = hit.id;
				statusBanner = `Restored "${hit.gerberBundle}" from IndexedDB cache.`;
			}
		}
	});

	$effect(() => {
		if (!viewportReady) return;
		saveGerberViewport({ zoom, panX, panY });
	});

	/** @param {string} id */
	function handlePresetChange(id) {
		selectedPresetId = id;
		const found = DEMO_BOARDS.find((b) => b.id === id);
		if (found) {
			activeBoard = found;
			selectedPad = null;
			saveActiveGerberId('');
			statusBanner = '';
		}
	}

	/** @param {import('#lib/utils/gerberParser.js').ParsedBundleResult} parsed @param {string} filename */
	async function applyParsedBundle(parsed, filename) {
		if (parsed.rawCount === 0) {
			statusBanner = `No Gerber pads, traces, or drill holes found in "${filename}".`;
			return;
		}
		/** @type {Map<string, number[]>} */
		const netMap = new Map();
		for (const pad of parsed.pads) {
			const list = netMap.get(pad.net) ?? [];
			if (pad.pin !== null && !list.includes(pad.pin)) list.push(pad.pin);
			netMap.set(pad.net, list);
		}
		/** @type {import('#lib/data/gridtest.js').NetInfo[]} */
		const nets = Array.from(netMap.entries()).map(([name, pins]) => ({
			name,
			pins,
			reachable: pins.length > 0,
			color: pins.length > 0 ? '#16A34A' : '#94A3B8'
		}));

		const newBoard = {
			id: `gerber-${Date.now()}`,
			name: filename,
			gerberBundle: filename,
			layers: parsed.layers,
			boardSizeMm: `${parsed.bounds.widthMm} × ${parsed.bounds.heightMm} mm`,
			totalNetsInGerber: Math.max(nets.length, 1),
			reachableNets: nets.filter((n) => n.reachable).length,
			scanTimeSec: 0,
			nets,
			traces: [],
			rawGerberTraces: parsed.traces,
			outlineTraces: parsed.outlineTraces,
			polygons: parsed.polygons,
			bounds: { widthMm: parsed.bounds.widthMm, heightMm: parsed.bounds.heightMm },
			faults: [],
			gerberPads: parsed.pads,
			drillHoles: parsed.drills
		};

		activeBoard = newBoard;
		selectedPresetId = newBoard.id;
		selectedPad = parsed.pads[0] ?? null;

		const cacheRes = await saveGerberToCache(newBoard);
		gerberHistory = cacheRes.history;
		statusBanner = cacheRes.saved
			? `Loaded & cached "${filename}" (${parsed.layers.length} layer(s), ${parsed.pads.length} pads, ${parsed.traces.length} traces).`
			: `Loaded "${filename}" (browser storage unavailable, active in memory).`;
	}

	/** @param {import('#lib/utils/gerberCache.js').GerberHistoryEntry} entry */
	function handleLoadCached(entry) {
		activeBoard = entry.board;
		selectedPresetId = entry.id;
		selectedPad = entry.board.gerberPads[0] ?? null;
		saveActiveGerberId(entry.id);
		statusBanner = `Loaded "${entry.gerberBundle}" from cache.`;
	}

	/** @param {string} id @param {MouseEvent} e */
	async function handleDeleteCached(id, e) {
		e.stopPropagation();
		gerberHistory = await removeGerberFromCache(id);
	}

	async function handleClearCache() {
		await clearGerberCache();
		gerberHistory = [];
		activeBoard = DEMO_BOARDS[0];
		selectedPresetId = DEMO_BOARDS[0].id;
		selectedPad = null;
		statusBanner = 'Cleared Gerber cache & history.';
	}

	/** @param {string} text @param {string} filename */
	async function loadGerberFromText(text, filename) {
		const parsed = parseGerberText(text, filename);
		await applyParsedBundle(parsed, filename);
	}

	/** @param {Event} e */
	async function handleFileUpload(e) {
		const target = /** @type {HTMLInputElement} */ (e.currentTarget);
		const file = target.files?.[0];
		if (!file) return;
		try {
			const parsed = await parseGerberFileOrZip(file);
			await applyParsedBundle(parsed, file.name);
		} catch (err) {
			statusBanner = `Failed to read "${file.name}": ${err instanceof Error ? err.message : 'Invalid file'}`;
		}
		target.value = '';
	}

	let onGridCount = $derived(activeBoard.gerberPads.filter((p) => p.pin !== null).length);
	let offGridCount = $derived(activeBoard.gerberPads.filter((p) => p.pin === null).length);
	let connectivity = $derived(tracePadConnectivity(activeBoard, selectedPad));
</script>

<svelte:head>
	<title>GridTest — Gerber Viewer</title>
</svelte:head>

<div class="min-h-screen bg-[#F8FAF9] text-[#0F1411]">
	<!-- Gerber Viewer Header -->
	<header class="sticky top-0 z-30 border-b border-black/15 bg-white/95 backdrop-blur-sm">
		<div class="mx-auto flex max-w-360 flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
			<div class="flex items-center gap-2.5">
				<a
					href="/"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black bg-white px-3 py-1.5 text-xs font-bold text-black transition hover:bg-black/5"
				>
					<ArrowLeft class="h-3.5 w-3.5" />
					Dashboard
				</a>
				<a
					href="/simulator"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/25 bg-[#F8FAF9] px-3 py-1.5 text-xs font-semibold text-black transition hover:border-black hover:bg-black/5"
				>
					<Compass class="h-3.5 w-3.5 text-[#16A34A]" />
					Simulator
				</a>
				<a
					href="/3d"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/25 bg-[#F8FAF9] px-3 py-1.5 text-xs font-semibold text-black transition hover:border-black hover:bg-black/5"
				>
					<Box class="h-3.5 w-3.5 text-[#16A34A]" />
					3D CAD
				</a>
				<div>
					<div class="flex items-center gap-2">
						<h1 class="text-base font-bold text-black">Gerber Viewer</h1>
						<span class="rounded border border-[#16A34A]/40 bg-[#DCFCE7] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#15803D]">
							RS-274X
						</span>
					</div>
					<p class="text-[11px] text-black/60">
						Standalone Gerber &amp; Pad Overlay Inspector • {activeBoard.gerberBundle}
					</p>
				</div>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<select
					value={selectedPresetId}
					onchange={(e) => handlePresetChange(e.currentTarget.value)}
					class="rounded-lg border border-black/20 bg-[#F8FAF9] px-2.5 py-1.5 text-xs font-semibold text-black focus:border-black focus:outline-none"
				>
					{#each DEMO_BOARDS as b}
						<option value={b.id}>{b.name}</option>
					{/each}
				</select>

				<button
					type="button"
					onclick={() => loadGerberFromText(SAMPLE_RS274X, 'sample_rs274x.gbr')}
					class="inline-flex items-center gap-1.5 rounded-lg border border-black bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-black/5 cursor-pointer"
				>
					<FileCode2 class="h-3.5 w-3.5 text-[#16A34A]" />
					Load Sample RS-274X
				</button>

				<input
					bind:this={fileInput}
					type="file"
					accept=".zip,.gbr,.gtl,.gbl,.gto,.gbo,.gts,.gbs,.gko,.gm1,.drl,.xln,.pho,.art,.txt"
					onchange={handleFileUpload}
					class="hidden"
				/>
				<button
					type="button"
					onclick={() => fileInput?.click()}
					class="inline-flex items-center gap-1.5 rounded-lg border border-black bg-[#16A34A] px-3.5 py-1.5 text-xs font-bold text-white shadow-[2px_2px_0px_#0f1411] hover:bg-[#15803D] cursor-pointer"
				>
					<Upload class="h-3.5 w-3.5" />
					Open Gerber / .ZIP
				</button>
			</div>
		</div>
	</header>

	<main class="mx-auto flex max-w-360 flex-col gap-4 px-4 py-5 sm:px-6">
		{#if statusBanner}
			<div class="rounded-lg border border-[#16A34A] bg-[#DCFCE7] px-4 py-2 text-xs font-semibold text-[#15803D]">
				{statusBanner}
			</div>
		{/if}

		<div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
			<!-- Main Gerber Canvas (8 cols) -->
			<section class="flex flex-col rounded-xl border border-black/20 bg-white shadow-sm lg:col-span-8">
				<!-- Layer Controls Toolbar -->
				<div class="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 px-4 py-3">
					<div class="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							onclick={() => (showPads = !showPads)}
							class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1 text-xs font-bold transition cursor-pointer {showPads
								? 'border-[#16A34A] bg-[#16A34A] text-white'
								: 'border-black/25 bg-white text-black/70 hover:bg-black/5'}"
						>
							{#if showPads}
								<Eye class="h-3.5 w-3.5" />
							{:else}
								<EyeOff class="h-3.5 w-3.5" />
							{/if}
							Pads Overlay: {showPads ? 'ON' : 'OFF'}
						</button>

						<button
							type="button"
							onclick={() => (showCopper = !showCopper)}
							class="shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {showCopper
								? 'border-black bg-black text-white'
								: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
						>
							Traces: {showCopper ? 'ON' : 'OFF'}
						</button>

						<button
							type="button"
							onclick={() => (showCopperFill = !showCopperFill)}
							class="shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {showCopperFill
								? 'border-black bg-black text-white'
								: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
						>
							Copper Fill: {showCopperFill ? 'ON' : 'OFF'}
						</button>

						<button
							type="button"
							onclick={() => (showDrills = !showDrills)}
							class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {showDrills
								? 'border-black bg-black text-white'
								: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
						>
							<CircleDot class="h-3.5 w-3.5" />
							Drills: {showDrills ? 'ON' : 'OFF'}
						</button>

						<button
							type="button"
							onclick={() => (showTrackFlow = !showTrackFlow)}
							class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {showTrackFlow
								? 'border-[#16A34A] bg-[#DCFCE7] text-[#15803D]'
								: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
						>
							<Activity class="h-3.5 w-3.5" />
							Track Flow: {showTrackFlow ? 'ON' : 'OFF'}
						</button>

						<button
							type="button"
							onclick={() => (showGridPins = !showGridPins)}
							class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {showGridPins
								? 'border-black bg-black text-white'
								: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
						>
							<Crosshair class="h-3.5 w-3.5" />
							{gridSize}×{gridSize} Pins: {showGridPins ? 'ON' : 'OFF'}
						</button>

						<!-- Top / Bottom Layer View Switcher -->
						<div class="inline-flex rounded-md border border-black/20 bg-[#F8FAF9] p-0.5 text-[11px] font-bold">
							{#each [
								{ id: 'both', label: 'Top + Bot' },
								{ id: 'top', label: 'Top (F.Cu)' },
								{ id: 'bottom', label: 'Bot (B.Cu)' }
							] as lv}
								<button
									type="button"
									onclick={() => (layerView = /** @type {'both' | 'top' | 'bottom'} */ (lv.id))}
									class="rounded px-2 py-0.5 transition cursor-pointer {layerView === lv.id
										? 'bg-black text-white'
										: 'text-black/65 hover:text-black'}"
								>
									{lv.label}
								</button>
							{/each}
						</div>

						<!-- Matrix Size Stepper -->
						<div class="inline-flex items-center gap-1 rounded-md border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 font-mono text-[11px] font-bold text-black">
							<span class="text-black/55">Matrix:</span>
							<button
								type="button"
								onclick={() => (gridSize = Math.max(4, gridSize - 2))}
								class="rounded px-1.5 py-0.5 hover:bg-black/10 cursor-pointer"
								title="Decrease matrix size"
							>
								−
							</button>
							<span>{gridSize}×{gridSize} ({gridSize * gridSize})</span>
							<button
								type="button"
								onclick={() => (gridSize = Math.min(24, gridSize + 2))}
								class="rounded px-1.5 py-0.5 hover:bg-black/10 cursor-pointer"
								title="Increase matrix size"
							>
								+
							</button>
						</div>
					</div>

					<!-- Zoom Controls -->
					<div class="flex items-center gap-1 font-mono text-xs">
						<button
							type="button"
							onclick={() => (zoom = Math.max(0.5, Number((zoom / 1.25).toFixed(2))))}
							class="rounded border border-black/20 bg-white p-1.5 hover:bg-black/5 cursor-pointer"
							title="Zoom Out"
						>
							<ZoomOut class="h-3.5 w-3.5" />
						</button>
						<span class="w-14 text-center font-bold">{Math.round(zoom * 100)}%</span>
						<button
							type="button"
							onclick={() => (zoom = Math.min(10.0, Number((zoom * 1.25).toFixed(2))))}
							class="rounded border border-black/20 bg-white p-1.5 hover:bg-black/5 cursor-pointer"
							title="Zoom In (up to 1000%)"
						>
							<ZoomIn class="h-3.5 w-3.5" />
						</button>
						<button
							type="button"
							onclick={() => {
								zoom = 1;
								gerberCanvasRef?.resetPan();
							}}
							class="rounded border border-black/20 bg-white p-1.5 hover:bg-black/5 cursor-pointer"
							title="Reset Zoom & Pan"
						>
							<RotateCcw class="h-3.5 w-3.5" />
						</button>
					</div>
				</div>

				<!-- GPU-Accelerated Gerber Canvas Viewport -->
				<div
					onwheel={(e) => {
						e.preventDefault();
						const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
						zoom = Math.min(10.0, Math.max(0.5, Number((zoom * factor).toFixed(2))));
					}}
					class="flex min-h-135 items-center justify-center overflow-hidden bg-[#F8FAF9] p-4"
				>
					<GerberCanvas
						bind:this={gerberCanvasRef}
						board={activeBoard}
						{gridSize}
						{layerView}
						{showPads}
						{showCopper}
						{showCopperFill}
						{showDrills}
						{showGridPins}
						{showTrackFlow}
						{zoom}
						bind:panX
						bind:panY
						{selectedPad}
						{connectivity}
						onSelectPad={(pad) => (selectedPad = pad)}
					/>
				</div>

				<!-- Legend -->
				<div class="flex flex-wrap items-center justify-center gap-4 border-t border-black/10 bg-white px-4 py-2.5 text-[11px] font-medium text-black/70">
					<span class="inline-flex items-center gap-1.5">
						<Square class="h-3 w-3 fill-[#16A34A]/40 text-[#15803D]" />
						Top (F.Cu)
					</span>
					<span class="inline-flex items-center gap-1.5">
						<Square class="h-3 w-3 fill-[#DC2626]/40 text-[#B91C1C]" />
						Bottom (B.Cu)
					</span>
					<span class="inline-flex items-center gap-1.5">
						<Square class="h-3 w-3 fill-black/20 text-black" />
						Off-Grid Pad
					</span>
					<span class="inline-flex items-center gap-1.5">
						<span class="h-2.5 w-2.5 rounded-full border border-black bg-white"></span>
						Drill / PTH
					</span>
					<span class="inline-flex items-center gap-1.5">
						<span class="h-2.5 w-2.5 rounded-full border border-dashed border-[#DC2626]"></span>
						{gridSize}×{gridSize} Pin Target
					</span>
				</div>
			</section>

			<!-- Right Sidebar: Pad Inspector & Pad List (4 cols) -->
			<aside class="flex flex-col gap-4 lg:col-span-4">
				<!-- Summary Card -->
				<section class="rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<h2 class="text-sm font-bold text-black">Gerber Layer Summary</h2>
					<div class="mt-3 grid grid-cols-2 gap-2.5">
						<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
							<div class="text-[11px] font-semibold text-black/60">Total Pads</div>
							<div class="font-mono text-lg font-bold text-black">{activeBoard.gerberPads.length}</div>
						</div>
						<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
							<div class="text-[11px] font-semibold text-black/60">Drill Holes</div>
							<div class="font-mono text-lg font-bold text-black">{activeBoard.drillHoles.length}</div>
						</div>
						<div class="rounded-lg border border-black/15 bg-[#DCFCE7]/50 p-2.5">
							<div class="text-[11px] font-semibold text-[#15803D]">On-Grid Pads</div>
							<div class="font-mono text-lg font-bold text-[#15803D]">{onGridCount}</div>
						</div>
						<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
							<div class="text-[11px] font-semibold text-black/60">Off-Grid Pads</div>
							<div class="font-mono text-lg font-bold text-black">{offGridCount}</div>
						</div>
					</div>
				</section>

				<!-- Selected Pad Inspector -->
				<section class="rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<h2 class="text-sm font-bold text-black">Selected Pad Inspector</h2>
					{#if selectedPad}
						<div class="mt-2.5 space-y-1.5 text-xs">
							<div class="flex justify-between">
								<span class="text-black/60">Pad ID</span>
								<span class="font-mono font-bold text-black">{selectedPad.id}</span>
							</div>
							<div class="flex justify-between">
								<span class="text-black/60">Coordinates</span>
								<span class="font-mono font-semibold text-black">
									X {selectedPad.xMm} mm, Y {selectedPad.yMm} mm
								</span>
							</div>
							<div class="flex justify-between">
								<span class="text-black/60">Aperture</span>
								<span class="font-mono text-black">
									{selectedPad.shape} ({selectedPad.wMm} × {selectedPad.hMm} mm)
								</span>
							</div>
							<div class="flex justify-between">
								<span class="text-black/60">Net</span>
								<span class="font-mono font-bold text-[#15803D]">{selectedPad.net}</span>
							</div>
							<div class="flex justify-between">
								<span class="text-black/60">Grid Pin</span>
								<span class="font-mono font-bold text-black">
									{selectedPad.pin ? `Pin P${selectedPad.pin}` : 'Off-grid (NC)'}
								</span>
							</div>
							<div class="flex justify-between border-t border-black/10 pt-1.5">
								<span class="text-black/60">Tracked Segments</span>
								<span class="font-mono font-bold text-[#15803D]">
									{connectivity.connectedRawTraces.length + connectivity.connectedDemoTraces.length}
								</span>
							</div>
							<div class="flex justify-between">
								<span class="text-black/60">Connected Pads</span>
								<span class="font-mono font-bold text-[#15803D]">
									{connectivity.connectedPadIds.size} pad(s)
								</span>
							</div>
						</div>
					{:else}
						<p class="mt-2 text-xs text-black/55">
							Click any pad directly on the Gerber canvas to inspect its coordinates and aperture.
						</p>
					{/if}
				</section>

				<!-- Gerber History (Cached) -->
				<section class="rounded-xl border border-black/20 bg-white shadow-sm">
					<div class="flex items-center justify-between border-b border-black/10 px-4 py-3">
						<div class="flex items-center gap-2">
							<History class="h-4 w-4 text-[#16A34A]" />
							<h2 class="text-sm font-bold text-black">Gerber History (Cached)</h2>
						</div>
						{#if gerberHistory.length > 0}
							<button
								type="button"
								onclick={handleClearCache}
								class="inline-flex items-center gap-1 rounded border border-[#DC2626]/40 bg-[#FEE2E2] px-2 py-0.5 text-[11px] font-bold text-[#B91C1C] transition hover:bg-[#DC2626] hover:text-white cursor-pointer"
							>
								<Trash2 class="h-3 w-3" />
								Clear Cache
							</button>
						{/if}
					</div>

					{#if gerberHistory.length === 0}
						<p class="px-4 py-4 text-xs text-black/55">
							No cached Gerber files yet. Open a <code>.zip</code> or <code>.gbr</code> file to save it locally.
						</p>
					{:else}
						<div class="max-h-64 divide-y divide-black/10 overflow-y-auto">
							{#each gerberHistory as entry}
								<div
									role="button"
									tabindex="0"
									onclick={() => handleLoadCached(entry)}
									onkeydown={(e) => e.key === 'Enter' && handleLoadCached(entry)}
									class="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs transition hover:bg-[#F8FAF9] cursor-pointer {activeBoard.id === entry.id
										? 'bg-[#DCFCE7]/60'
										: ''}"
								>
									<div class="min-w-0">
										<div class="truncate font-mono font-bold text-black">{entry.gerberBundle}</div>
										<div class="font-mono text-[10px] text-black/55">
											{entry.boardSizeMm} • {entry.padCount} pads • {entry.savedAt}
										</div>
									</div>
									<button
										type="button"
										onclick={(e) => handleDeleteCached(entry.id, e)}
										title="Remove from cache"
										class="rounded p-1 text-black/40 hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
									>
										<X class="h-3.5 w-3.5" />
									</button>
								</div>
							{/each}
						</div>
					{/if}
				</section>
			</aside>
		</div>
	</main>
</div>
