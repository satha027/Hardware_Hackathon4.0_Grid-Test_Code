<script>
	import HeaderBar from '#lib/components/HeaderBar.svelte';
	import PinGridBoard from '#lib/components/PinGridBoard.svelte';
	import DiagnosisPanel from '#lib/components/DiagnosisPanel.svelte';
	import BatchHistory from '#lib/components/BatchHistory.svelte';
	import { DEMO_BOARDS, INITIAL_BATCH_HISTORY } from '#lib/data/gridtest.js';
	import { parseGerberFileOrZip } from '#lib/utils/gerberParser.js';

	let presets = $state([...DEMO_BOARDS]);
	let selectedPresetId = $state('demo-good');
	let lidClosed = $state(true);
	let isScanning = $state(false);
	let activeScanPin = $state(1);
	let selectedPin = $state(11);
	let nextBoardNum = $state(419);
	let activeBoardId = $state('GT-2026-0418');
	let history = $state([...INITIAL_BATCH_HISTORY]);
	let uploadNotice = $state('');

	let currentBoard = $derived(
		presets.find((b) => b.id === selectedPresetId) ?? presets[0]
	);

	let servoState = $derived.by(() => {
		if (isScanning) return 'NEUTRAL';
		return currentBoard.faults.length === 0 ? 'PASS_TRAY' : 'FAIL_TRAY';
	});

	/** @param {string} id */
	function handleSelectPreset(id) {
		selectedPresetId = id;
		const b = presets.find((item) => item.id === id);
		if (b && b.faults.length > 0) {
			selectedPin = b.faults[0].pins[0];
		} else {
			selectedPin = 11;
		}
	}

	function handleToggleLid() {
		lidClosed = !lidClosed;
	}

	function handleRunScan() {
		if (!lidClosed || isScanning) return;
		isScanning = true;
		activeScanPin = 1;

		const interval = setInterval(() => {
			if (activeScanPin < 64) {
				activeScanPin += 1;
			} else {
				clearInterval(interval);
				isScanning = false;

				const newId = `GT-2026-0${nextBoardNum}`;
				nextBoardNum += 1;
				activeBoardId = newId;

				const opens = currentBoard.faults.filter((f) => f.type === 'OPEN').length;
				const shorts = currentBoard.faults.filter((f) => f.type === 'SHORT').length;
				const result = opens + shorts === 0 ? 'PASS' : 'FAIL';
				const coveragePct = Number(
					((currentBoard.reachableNets / currentBoard.totalNetsInGerber) * 100).toFixed(1)
				);

				const now = new Date();
				const timestamp = now.toTimeString().slice(0, 8);

				history = [
					{
						boardId: newId,
						presetId: currentBoard.id,
						boardName: currentBoard.name.replace(/^Demo \d+:\s*/, ''),
						gerberBundle: currentBoard.gerberBundle,
						timestamp,
						coveragePct,
						scanTimeSec: currentBoard.scanTimeSec,
						opens,
						shorts,
						result,
						tray: result === 'PASS' ? 'PASS_TRAY' : 'FAIL_TRAY'
					},
					...history
				];
			}
		}, 20);
	}

	/** @param {File} file */
	async function handleUploadGerber(file) {
		const id = `custom-${Date.now()}`;
		const cleanName = file.name.replace(/\.[^/.]+$/, '');

		try {
			const parsed = await parseGerberFileOrZip(file);
			if (parsed.rawCount > 0) {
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
					note: pins.length === 0 ? 'Off-grid pad' : undefined,
					color: pins.length > 0 ? '#16A34A' : '#94A3B8'
				}));
				const reachableNets = nets.filter((n) => n.reachable).length;

				/** @type {import('#lib/data/gridtest.js').BoardPreset & { rawGerberTraces?: import('#lib/utils/gerberParser.js').GerberTrace[], bounds?: { widthMm: number, heightMm: number } }} */
				const parsedBoard = {
					id,
					name: `Gerber: ${cleanName}`,
					gerberBundle: file.name,
					layers: parsed.layers,
					boardSizeMm: `${parsed.bounds.widthMm} × ${parsed.bounds.heightMm} mm`,
					totalNetsInGerber: Math.max(nets.length, 1),
					reachableNets,
					scanTimeSec: 1.34,
					nets,
					traces: [],
					rawGerberTraces: parsed.traces,
					bounds: { widthMm: parsed.bounds.widthMm, heightMm: parsed.bounds.heightMm },
					faults: [],
					gerberPads: parsed.pads,
					drillHoles: parsed.drills
				};

				presets = [parsedBoard, ...presets];
				selectedPresetId = id;
				selectedPin = parsed.pads.find((p) => p.pin !== null)?.pin ?? 1;
				uploadNotice = `Parsed "${file.name}" (${parsed.layers.length} layer(s)): ${parsed.pads.length} pads, ${parsed.traces.length} traces, ${parsed.drills.length} drills.`;
				setTimeout(() => {
					uploadNotice = '';
				}, 5000);
				return;
			}
		} catch (err) {
			uploadNotice = `Could not parse "${file.name}": ${err instanceof Error ? err.message : 'Invalid Gerber/ZIP'}`;
			setTimeout(() => {
				uploadNotice = '';
			}, 5000);
			return;
		}

		uploadNotice = `No Gerber pads or traces found inside "${file.name}".`;
		setTimeout(() => {
			uploadNotice = '';
		}, 5000);
	}

	/** @param {import('#lib/data/gridtest.js').BatchHistoryRow} row */
	function handleSelectHistoryRow(row) {
		if (presets.some((p) => p.id === row.presetId)) {
			handleSelectPreset(row.presetId);
			activeBoardId = row.boardId;
		}
	}
</script>

<div class="min-h-screen bg-[#F8FAF9] text-[#0F1411]">
	<HeaderBar
		{presets}
		{selectedPresetId}
		{lidClosed}
		{isScanning}
		{servoState}
		onSelectPreset={handleSelectPreset}
		onToggleLid={handleToggleLid}
		onRunScan={handleRunScan}
		onUploadGerber={handleUploadGerber}
	/>

	<main class="mx-auto flex max-w-360 flex-col gap-5 px-4 py-5 sm:px-6">
		{#if !lidClosed}
			<div class="rounded-lg border border-[#DC2626] bg-[#FEE2E2] px-4 py-2.5 text-xs font-semibold text-[#B91C1C]">
				Limit switch open: Place bare PCB against corner locating pins and close the lid to arm the 64-pin scan.
			</div>
		{/if}

		{#if uploadNotice}
			<div class="rounded-lg border border-[#16A34A] bg-[#DCFCE7] px-4 py-2.5 text-xs font-semibold text-[#15803D]">
				{uploadNotice}
			</div>
		{/if}

		<!-- Primary 2-Column Workspace -->
		<div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
			<div class="lg:col-span-6">
				<PinGridBoard
					board={currentBoard}
					{isScanning}
					{activeScanPin}
					{selectedPin}
					onSelectPin={(/** @type {number} */ pin) => (selectedPin = pin)}
				/>
			</div>

			<div class="lg:col-span-6">
				<DiagnosisPanel
					board={currentBoard}
					{activeBoardId}
					lastScanTimeSec={currentBoard.scanTimeSec}
					onSelectPin={(/** @type {number} */ pin) => (selectedPin = pin)}
				/>
			</div>
		</div>

		<!-- Bottom Batch History & Prototype Benchmark -->
		<BatchHistory {history} onSelectHistoryRow={handleSelectHistoryRow} />
	</main>
</div>
