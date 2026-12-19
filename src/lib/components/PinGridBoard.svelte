<script>
	import { GRID_SIZE, getPinHardwareSource, pinToCoord } from '#lib/data/gridtest.js';
	import {
		Crosshair,
		Eye,
		EyeOff,
		AlertTriangle,
		CheckCircle2,
		Sparkles,
		CircleDot,
		Square
	} from '@lucide/svelte';

	/**
	 * @type {{
	 *   board: import('#lib/data/gridtest.js').BoardPreset & { rawGerberTraces?: import('#lib/utils/gerberParser.js').GerberTrace[], bounds?: { widthMm: number, heightMm: number } },
	 *   isScanning: boolean,
	 *   activeScanPin: number,
	 *   selectedPin: number,
	 *   onSelectPin: (pin: number) => void
	 * }}
	 */
	let {
		board,
		isScanning,
		activeScanPin,
		selectedPin,
		onSelectPin
	} = $props();

	let showPads = $state(true);
	let showTraces = $state(true);
	let showDrills = $state(true);
	let showPins = $state(true);
	let showPinLabels = $state(true);
	let halfPitchShift = $state(false);

	/** @type {import('#lib/utils/gerberParser.js').GerberPad | null} */
	let selectedPad = $state(null);

	// Map pinNumber -> net object
	let pinToNet = $derived.by(() => {
		/** @type {Map<number, import('#lib/data/gridtest.js').NetInfo>} */
		const map = new Map();
		for (const net of board.nets) {
			for (const p of net.pins) {
				map.set(p, net);
			}
		}
		return map;
	});

	// Map pinNumber -> fault object
	let pinFaultMap = $derived.by(() => {
		/** @type {Map<number, import('#lib/data/gridtest.js').FaultInfo>} */
		const map = new Map();
		for (const f of board.faults) {
			for (const p of f.pins) {
				map.set(p, f);
			}
		}
		return map;
	});

	let boardSpanMm = $derived(
		Math.max(board.bounds?.widthMm ?? 18, board.bounds?.heightMm ?? 18, 1)
	);

	/**
	 * Convert physical mm to SVG canvas coordinates (44..356)
	 * @param {number} mm
	 * @returns {number}
	 */
	function mmToSvg(mm) {
		return 44 + (mm / boardSpanMm) * 312;
	}

	/**
	 * @param {number} sizeMm
	 * @returns {number}
	 */
	function sizeToSvg(sizeMm) {
		return Math.max(3, (sizeMm / boardSpanMm) * 312);
	}

	/**
	 * @param {number} pinNumber
	 * @returns {{ x: number, y: number }}
	 */
	function pinCenter(pinNumber) {
		const { row, col } = pinToCoord(pinNumber);
		const step = 44;
		const offset = 46;
		const shiftPx = halfPitchShift ? 11 : 0; // visual 1.27 mm half-pitch shift
		return {
			x: offset + (col - 1) * step + shiftPx,
			y: offset + (row - 1) * step + shiftPx
		};
	}

	let inspectedPin = $derived(selectedPin ?? 11);
	let inspectedCoord = $derived(pinToCoord(inspectedPin));
	let inspectedHw = $derived(getPinHardwareSource(inspectedPin));
	let inspectedNet = $derived(pinToNet.get(inspectedPin) ?? null);
	let inspectedFault = $derived(pinFaultMap.get(inspectedPin) ?? null);
</script>

<section class="flex flex-col rounded-xl border border-black/20 bg-white shadow-sm">
	<!-- Card Header -->
	<div class="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 px-4 py-3">
		<div>
			<div class="flex items-center gap-2">
				<h2 class="text-sm font-bold text-black">Custom Gerber Viewer &amp; 8×8 Pad Overlay</h2>
				<span class="rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-black/70">
					{board.boardSizeMm}
				</span>
			</div>
			<p class="text-xs text-black/60">
				Source: <span class="font-mono font-medium text-black">{board.gerberBundle}</span>
				• {board.gerberPads.length} pads • {board.drillHoles.length} drills
			</p>
		</div>

		<!-- Layer & Pad Overlay Visibility Toggles -->
		<div class="flex flex-wrap items-center gap-1.5">
			<button
				type="button"
				onclick={() => (showPads = !showPads)}
				class="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-bold transition cursor-pointer {showPads
					? 'border-[#16A34A] bg-[#16A34A] text-white'
					: 'border-black/25 bg-white text-black/65 hover:bg-black/5'}"
			>
				{#if showPads}
					<Eye class="h-3 w-3" />
				{:else}
					<EyeOff class="h-3 w-3" />
				{/if}
				Pads Overlay: {showPads ? 'ON' : 'OFF'}
			</button>

			<button
				type="button"
				onclick={() => (showTraces = !showTraces)}
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {showTraces
					? 'border-black bg-black text-white'
					: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
			>
				Copper
			</button>

			<button
				type="button"
				onclick={() => (showDrills = !showDrills)}
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {showDrills
					? 'border-black bg-black text-white'
					: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
			>
				<CircleDot class="h-3 w-3" />
				Drills
			</button>

			<button
				type="button"
				onclick={() => (showPins = !showPins)}
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {showPins
					? 'border-black bg-black text-white'
					: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
			>
				<Crosshair class="h-3 w-3" />
				8×8 Pins
			</button>

			<button
				type="button"
				onclick={() => (showPinLabels = !showPinLabels)}
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {showPinLabels
					? 'border-black bg-black text-white'
					: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
			>
				Labels
			</button>

			<button
				type="button"
				onclick={() => (halfPitchShift = !halfPitchShift)}
				title="Simulate second placement shifted by 1.27 mm for half-pitch sampling"
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {halfPitchShift
					? 'border-[#16A34A] bg-[#DCFCE7] text-[#15803D]'
					: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
			>
				<Sparkles class="h-3 w-3" />
				+1.27 mm
			</button>
		</div>
	</div>

	<!-- Interactive SVG Gerber & Pin Grid Canvas -->
	<div class="relative flex flex-col items-center justify-center bg-[#F8FAF9] p-4">
		<!-- Scan Progress Bar -->
		{#if isScanning}
			<div class="mb-3 w-full max-w-110 rounded-lg border border-black bg-white px-3 py-2">
				<div class="mb-1 flex items-center justify-between font-mono text-[11px] font-semibold">
					<span class="text-black">Driving Pin P{activeScanPin} LOW → Reading 63 peers</span>
					<span class="text-[#16A34A]">{Math.round((activeScanPin / 64) * 100)}%</span>
				</div>
				<div class="h-1.5 w-full overflow-hidden rounded-full bg-black/10">
					<div
						class="h-full bg-[#16A34A] transition-all duration-75"
						style="width: {(activeScanPin / 64) * 100}%"
					></div>
				</div>
			</div>
		{/if}

		<div class="w-full max-w-110 rounded-xl border-2 border-black bg-white p-2 shadow-[4px_4px_0px_#0f1411]">
			<svg viewBox="0 0 400 400" class="h-auto w-full select-none">
				<!-- Subtle 2.54 mm pitch grid lines -->
				{#each Array(GRID_SIZE) as _, idx}
					{@const pos = 46 + idx * 44}
					<line x1={pos} y1="24" x2={pos} y2="376" stroke="#0F1411" stroke-opacity="0.06" stroke-width="1" />
					<line x1="24" y1={pos} x2="376" y2={pos} stroke="#0F1411" stroke-opacity="0.06" stroke-width="1" />
					<text x={pos} y="16" text-anchor="middle" class="fill-black/40 font-mono text-[9px] font-semibold">
						C{idx + 1}
					</text>
					<text x="14" y={pos + 3} text-anchor="middle" class="fill-black/40 font-mono text-[9px] font-semibold">
						R{idx + 1}
					</text>
				{/each}

				<!-- Edge.Cuts Bare PCB Outline & Corner Locating Pins -->
				<rect
					x="24"
					y="24"
					width="352"
					height="352"
					rx="10"
					fill="#16A34A"
					fill-opacity="0.04"
					stroke="#0F1411"
					stroke-width="1.5"
					stroke-dasharray="5 3"
				/>
				{#each [
					[32, 32],
					[368, 32],
					[32, 368],
					[368, 368]
				] as [lx, ly]}
					<circle cx={lx} cy={ly} r="4" fill="#FFFFFF" stroke="#0F1411" stroke-width="1.5" />
				{/each}

				<!-- Copper Traces Layer -->
				{#if showTraces}
					{#each board.traces as trace}
						{@const a = pinCenter(trace.from)}
						{@const b = pinCenter(trace.to)}
						{@const midX = (a.x + b.x) / 2}
						{@const midY = (a.y + b.y) / 2}
						<line
							x1={a.x}
							y1={a.y}
							x2={b.x}
							y2={b.y}
							stroke={trace.broken ? '#DC2626' : '#16A34A'}
							stroke-width={trace.broken ? '3' : '2.5'}
							stroke-dasharray={trace.broken ? '5 4' : undefined}
							stroke-linecap="round"
							opacity={trace.broken ? '0.95' : '0.6'}
						/>
						{#if trace.broken}
							<g transform={`translate(${midX}, ${midY})`}>
								<circle r="9" fill="#FEE2E2" stroke="#DC2626" stroke-width="1.5" />
								<path d="M-4 -4 L4 4 M4 -4 L-4 4" stroke="#DC2626" stroke-width="2" stroke-linecap="round" />
							</g>
						{/if}
					{/each}

					{#if board.rawGerberTraces}
						{#each board.rawGerberTraces as rt}
							<line
								x1={mmToSvg(rt.x1Mm)}
								y1={mmToSvg(rt.y1Mm)}
								x2={mmToSvg(rt.x2Mm)}
								y2={mmToSvg(rt.y2Mm)}
								stroke="#16A34A"
								stroke-width="2.5"
								stroke-linecap="round"
								opacity="0.7"
							/>
						{/each}
					{/if}
				{/if}

				<!-- Gerber Pads Overlay (Visible ON / OFF) -->
				{#if showPads}
					{#each board.gerberPads as pad}
						{@const px = mmToSvg(pad.xMm)}
						{@const py = mmToSvg(pad.yMm)}
						{@const pw = sizeToSvg(pad.wMm)}
						{@const ph = sizeToSvg(pad.hMm)}
						{@const isOffGrid = pad.pin === null}
						{@const isPadSelected = selectedPad?.id === pad.id}

						<g
							role="button"
							tabindex="0"
							onclick={() => {
								selectedPad = pad;
								if (pad.pin !== null) onSelectPin(pad.pin);
							}}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									selectedPad = pad;
									if (pad.pin !== null) onSelectPin(pad.pin);
								}
							}}
							class="cursor-pointer"
						>
							{#if pad.shape === 'rect'}
								<rect
									x={px - pw / 2}
									y={py - ph / 2}
									width={pw}
									height={ph}
									rx="2.5"
									fill={isOffGrid ? '#0F1411' : '#16A34A'}
									fill-opacity={isOffGrid ? '0.18' : '0.28'}
									stroke={isPadSelected ? '#DC2626' : isOffGrid ? '#0F1411' : '#15803D'}
									stroke-width={isPadSelected ? '2' : '1.4'}
								/>
							{:else if pad.shape === 'obround'}
								<rect
									x={px - pw / 2}
									y={py - ph / 2}
									width={pw}
									height={ph}
									rx={Math.min(pw, ph) / 2}
									fill={isOffGrid ? '#0F1411' : '#16A34A'}
									fill-opacity={isOffGrid ? '0.18' : '0.28'}
									stroke={isPadSelected ? '#DC2626' : isOffGrid ? '#0F1411' : '#15803D'}
									stroke-width={isPadSelected ? '2' : '1.4'}
								/>
							{:else}
								<circle
									cx={px}
									cy={py}
									r={pw / 2}
									fill={isOffGrid ? '#0F1411' : '#16A34A'}
									fill-opacity={isOffGrid ? '0.18' : '0.28'}
									stroke={isPadSelected ? '#DC2626' : isOffGrid ? '#0F1411' : '#15803D'}
									stroke-width={isPadSelected ? '2' : '1.4'}
								/>
							{/if}
						</g>
					{/each}
				{/if}

				<!-- Excellon Drill / PTH Holes Layer -->
				{#if showDrills}
					{#each board.drillHoles as hole}
						<circle
							cx={mmToSvg(hole.xMm)}
							cy={mmToSvg(hole.yMm)}
							r={Math.max(2, sizeToSvg(hole.diaMm) / 2)}
							fill="#FFFFFF"
							stroke="#0F1411"
							stroke-width="1"
						/>
					{/each}
				{/if}

				<!-- Solder Bridge Short Arcs -->
				{#each board.faults.filter((f) => f.type === 'SHORT') as shortFault}
					{@const pA = pinCenter(shortFault.pins[0])}
					{@const pB = pinCenter(shortFault.pins[1])}
					{@const midX = (pA.x + pB.x) / 2}
					{@const midY = (pA.y + pB.y) / 2}
					<line
						x1={pA.x}
						y1={pA.y}
						x2={pB.x}
						y2={pB.y}
						stroke="#DC2626"
						stroke-width="4"
						stroke-linecap="round"
					/>
					<rect x={midX - 18} y={midY - 22} width="36" height="14" rx="3" fill="#DC2626" />
					<text x={midX} y={midY - 12} text-anchor="middle" class="fill-white font-mono text-[8px] font-bold">
						SHORT
					</text>
				{/each}

				<!-- 64 Contact Pins Overlay -->
				{#if showPins}
					{#each Array(64) as _, i}
						{@const pinNum = i + 1}
						{@const pos = pinCenter(pinNum)}
						{@const net = pinToNet.get(pinNum)}
						{@const fault = pinFaultMap.get(pinNum)}
						{@const isActiveScan = isScanning && activeScanPin === pinNum}
						{@const isSelected = inspectedPin === pinNum}

						<g
							role="button"
							tabindex="0"
							onclick={() => {
								selectedPad = null;
								onSelectPin(pinNum);
							}}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									selectedPad = null;
									onSelectPin(pinNum);
								}
							}}
							class="cursor-pointer"
						>
							{#if isSelected}
								<circle
									cx={pos.x}
									cy={pos.y}
									r="17"
									fill="none"
									stroke="#0F1411"
									stroke-width="2"
									stroke-dasharray="3 2"
								/>
							{/if}

							{#if isActiveScan}
								<circle
									cx={pos.x}
									cy={pos.y}
									r="16"
									fill="#16A34A"
									fill-opacity="0.2"
									stroke="#16A34A"
									stroke-width="2"
								/>
							{/if}

							<circle
								cx={pos.x}
								cy={pos.y}
								r="10.5"
								fill={fault ? '#FEE2E2' : net ? '#DCFCE7' : '#FFFFFF'}
								fill-opacity={showPads ? '0.78' : '1'}
								stroke={fault
									? '#DC2626'
									: isActiveScan
										? '#0F1411'
										: net
											? '#16A34A'
											: '#CBD5E1'}
								stroke-width={fault || isSelected ? '2.2' : '1.4'}
							/>

							{#if showPinLabels}
								<text
									x={pos.x}
									y={pos.y + 3}
									text-anchor="middle"
									class="font-mono text-[8px] font-bold {fault
										? 'fill-[#B91C1C]'
										: net
											? 'fill-[#15803D]'
											: 'fill-black/45'}"
								>
									{pinNum}
								</text>
							{/if}
						</g>
					{/each}
				{/if}
			</svg>
		</div>

		<!-- Legend -->
		<div class="mt-3 flex flex-wrap items-center justify-center gap-3.5 text-[11px] font-medium text-black/70">
			<span class="inline-flex items-center gap-1.5">
				<Square class="h-3 w-3 fill-[#16A34A]/30 text-[#15803D]" />
				On-Grid Gerber Pad
			</span>
			<span class="inline-flex items-center gap-1.5">
				<Square class="h-3 w-3 fill-black/20 text-black" />
				Off-Grid Pad
			</span>
			<span class="inline-flex items-center gap-1.5">
				<span class="h-3 w-3 rounded-full border border-[#16A34A] bg-[#DCFCE7]"></span>
				Mapped Pin
			</span>
			<span class="inline-flex items-center gap-1.5">
				<span class="h-3 w-3 rounded-full border-2 border-[#DC2626] bg-[#FEE2E2]"></span>
				Fault
			</span>
			<span class="inline-flex items-center gap-1.5">
				<span class="h-2.5 w-2.5 rounded-full border border-black bg-white"></span>
				Drill Hole
			</span>
		</div>
	</div>

	<!-- Pin & Gerber Pad Inspector Footer -->
	<div class="border-t border-black/10 bg-white px-4 py-3">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex items-center gap-2.5">
				<div class="flex h-8 w-8 items-center justify-center rounded-lg border border-black bg-black font-mono text-xs font-bold text-white">
					{selectedPad ? 'PAD' : `P${inspectedPin}`}
				</div>
				<div>
					{#if selectedPad}
						<div class="flex items-center gap-2 text-xs font-bold text-black">
							<span class="font-mono">{selectedPad.id}</span>
							<span class="text-black/30">•</span>
							<span class="font-mono text-black/70">
								X: {selectedPad.xMm} mm, Y: {selectedPad.yMm} mm
							</span>
							<span class="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10px] text-black/70">
								{selectedPad.shape} {selectedPad.wMm}×{selectedPad.hMm} mm
							</span>
						</div>
						<p class="text-xs text-black/60">
							Net: <strong class="font-mono text-black">{selectedPad.net}</strong>
							• {selectedPad.pin ? `Aligned with Pin P${selectedPad.pin}` : 'Off-grid (not reached at 0.00 mm)'}
						</p>
					{:else}
						<div class="flex items-center gap-2 text-xs font-bold text-black">
							<span>Grid {inspectedCoord.label}</span>
							<span class="text-black/30">•</span>
							<span class="font-mono font-semibold text-black/70">{inspectedHw.node} / {inspectedHw.ch}</span>
							<span class="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10px] text-black/70">
								{inspectedHw.resistor} series
							</span>
						</div>
						<p class="text-xs text-black/60">
							{#if inspectedNet}
								Mapped Net: <strong class="font-mono text-black">{inspectedNet.name}</strong>
								({inspectedNet.pins.length} pins on grid)
							{:else}
								No copper pad under this pin at current {halfPitchShift ? '+1.27 mm' : '0.00 mm'} offset.
							{/if}
						</p>
					{/if}
				</div>
			</div>

			{#if inspectedFault}
				<span class="inline-flex items-center gap-1.5 rounded-md border border-[#DC2626] bg-[#FEE2E2] px-2.5 py-1 font-mono text-xs font-bold text-[#B91C1C]">
					<AlertTriangle class="h-3.5 w-3.5" />
					{inspectedFault.type}: {inspectedFault.netA}{inspectedFault.netB ? ` ↔ ${inspectedFault.netB}` : ''}
				</span>
			{:else if inspectedNet}
				<span class="inline-flex items-center gap-1.5 rounded-md border border-[#16A34A]/40 bg-[#DCFCE7] px-2.5 py-1 font-mono text-xs font-semibold text-[#15803D]">
					<CheckCircle2 class="h-3.5 w-3.5" />
					Continuity Verified
				</span>
			{/if}
		</div>
	</div>
</section>
