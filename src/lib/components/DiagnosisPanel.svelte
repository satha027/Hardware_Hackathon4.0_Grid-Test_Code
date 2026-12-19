<script>
	import { pinToCoord } from '#lib/data/gridtest.js';
	import {
		CheckCircle2,
		XCircle,
		AlertTriangle,
		Search,
		Volume2,
		Gauge,
		Clock
	} from '@lucide/svelte';

	/**
	 * @type {{
	 *   board: import('#lib/data/gridtest.js').BoardPreset,
	 *   activeBoardId: string,
	 *   lastScanTimeSec: number,
	 *   onSelectPin: (pin: number) => void
	 * }}
	 */
	let { board, activeBoardId, lastScanTimeSec, onSelectPin } = $props();

	let netFilter = $state('');

	let isPass = $derived(board.faults.length === 0);
	let coveragePct = $derived(
		board.totalNetsInGerber > 0
			? ((board.reachableNets / board.totalNetsInGerber) * 100).toFixed(1)
			: '0.0'
	);

	let filteredNets = $derived(
		board.nets.filter((n) => n.name.toLowerCase().includes(netFilter.trim().toLowerCase()))
	);
</script>

<div class="flex flex-col gap-4">
	<!-- Verdict Card -->
	<section
		class="rounded-xl border-2 bg-white p-4 shadow-[4px_4px_0px_#0f1411] {isPass
			? 'border-[#16A34A]'
			: 'border-[#DC2626]'}"
	>
		<div class="flex flex-wrap items-start justify-between gap-3">
			<div class="flex items-center gap-3">
				<div
					class="flex h-12 w-12 items-center justify-center rounded-xl border-2 border-black {isPass
						? 'bg-[#16A34A] text-white'
						: 'bg-[#DC2626] text-white'}"
				>
					{#if isPass}
						<CheckCircle2 class="h-7 w-7" />
					{:else}
						<XCircle class="h-7 w-7" />
					{/if}
				</div>
				<div>
					<div class="flex items-center gap-2">
						<span
							class="font-mono text-2xl font-black tracking-tight {isPass
								? 'text-[#15803D]'
								: 'text-[#DC2626]'}"
						>
							{isPass ? 'PASS' : 'FAIL'}
						</span>
						<span class="rounded border border-black/20 bg-[#F8FAF9] px-2 py-0.5 font-mono text-xs font-semibold text-black">
							{activeBoardId}
						</span>
					</div>
					<p class="text-xs font-medium text-black/70">
						{isPass
							? 'All reachable nets match Gerber netlist. Servo routed to PASS tray.'
							: `${board.faults.length} electrical fault(s) detected. Servo routed to FAIL tray.`}
					</p>
				</div>
			</div>

			<div class="flex items-center gap-1.5 rounded-lg border border-black/15 bg-[#F8FAF9] px-2.5 py-1.5 font-mono text-[11px] font-semibold text-black">
				<Volume2 class="h-3.5 w-3.5 {isPass ? 'text-[#16A34A]' : 'text-[#DC2626]'}" />
				{isPass ? 'LED: GREEN • 1× BEEP' : 'LED: RED • 3× ALARM'}
			</div>
		</div>

		<!-- Key Metrics Row -->
		<div class="mt-4 grid grid-cols-3 gap-2.5">
			<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
				<div class="flex items-center gap-1 text-[11px] font-semibold text-black/60">
					<Clock class="h-3 w-3" />
					Scan Time
				</div>
				<div class="mt-0.5 font-mono text-lg font-bold text-black">
					{lastScanTimeSec.toFixed(2)} s
				</div>
			</div>

			<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
				<div class="flex items-center gap-1 text-[11px] font-semibold text-black/60">
					<Gauge class="h-3 w-3" />
					Grid Coverage
				</div>
				<div class="mt-0.5 font-mono text-lg font-bold text-[#15803D]">
					{coveragePct}%
					<span class="text-xs font-normal text-black/60">({board.reachableNets}/{board.totalNetsInGerber})</span>
				</div>
			</div>

			<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
				<div class="flex items-center gap-1 text-[11px] font-semibold text-black/60">
					<AlertTriangle class="h-3 w-3" />
					Faults
				</div>
				<div class="mt-0.5 font-mono text-lg font-bold {isPass ? 'text-[#15803D]' : 'text-[#DC2626]'}">
					{board.faults.length}
					<span class="text-xs font-normal text-black/60">
						({board.faults.filter((f) => f.type === 'OPEN').length}O / {board.faults.filter((f) => f.type === 'SHORT').length}S)
					</span>
				</div>
			</div>
		</div>
	</section>

	<!-- Fault Diagnosis Section -->
	<section class="rounded-xl border border-black/20 bg-white shadow-sm">
		<div class="flex items-center justify-between border-b border-black/10 px-4 py-3">
			<h2 class="text-sm font-bold text-black">Fault Diagnosis (Netlist Diff)</h2>
			<span class="font-mono text-[11px] font-semibold text-black/60">
				{board.faults.length} active
			</span>
		</div>

		<div class="p-4">
			{#if board.faults.length === 0}
				<div class="flex items-center gap-3 rounded-lg border border-[#16A34A]/40 bg-[#DCFCE7] p-3 text-[#15803D]">
					<CheckCircle2 class="h-5 w-5 shrink-0" />
					<div class="text-xs">
						<p class="font-bold">Zero Opens &amp; Zero Shorts Detected</p>
						<p class="text-[#15803D]/80">
							64-pin continuity matrix matches the Gerber-extracted netlist within threshold (&lt; 2.2 kΩ).
						</p>
					</div>
				</div>
			{:else}
				<div class="flex flex-col gap-2.5">
					{#each board.faults as fault}
						<div class="rounded-lg border border-[#DC2626]/40 bg-[#FEE2E2]/55 p-3">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div class="flex items-center gap-2">
									<span class="rounded bg-[#DC2626] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
										{fault.type}
									</span>
									<span class="font-mono text-xs font-bold text-black">
										{fault.netA}
										{#if fault.netB}
											<span class="text-[#DC2626]">↔</span> {fault.netB}
										{/if}
									</span>
								</div>
								<span class="font-mono text-[10px] font-semibold text-[#B91C1C]">
									{fault.id}
								</span>
							</div>
							<p class="mt-1.5 text-xs text-black/80">{fault.detail}</p>
							<div class="mt-2 flex flex-wrap gap-1.5">
								{#each fault.pins as p}
									{@const coord = pinToCoord(p)}
									<button
										type="button"
										onclick={() => onSelectPin(p)}
										class="rounded border border-[#DC2626]/40 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FEE2E2] cursor-pointer"
									>
										Inspect P{p} ({coord.label})
									</button>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</section>

	<!-- Gerber Netlist & Reachability -->
	<section class="rounded-xl border border-black/20 bg-white shadow-sm">
		<div class="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 px-4 py-3">
			<div>
				<h2 class="text-sm font-bold text-black">Gerber Netlist &amp; Pin Mapping</h2>
				<p class="text-[11px] text-black/60">Copper merged across F.Cu, B.Cu &amp; PTH vias</p>
			</div>

			<div class="relative">
				<Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-black/40" />
				<input
					type="text"
					bind:value={netFilter}
					placeholder="Filter nets..."
					class="w-36 rounded-md border border-black/20 bg-[#F8FAF9] py-1 pl-7 pr-2 text-xs text-black placeholder:text-black/40 focus:border-black focus:outline-none"
				/>
			</div>
		</div>

		<div class="max-h-65 overflow-y-auto divide-y divide-black/10">
			{#each filteredNets as net}
				<div class="flex items-center justify-between gap-2 px-4 py-2.5 text-xs hover:bg-[#F8FAF9]">
					<div class="flex items-center gap-2">
						<span
							class="h-2.5 w-2.5 rounded-full border border-black/20"
							style="background-color: {net.reachable ? '#16A34A' : '#CBD5E1'}"
						></span>
						<span class="font-mono font-bold text-black">{net.name}</span>
					</div>

					<div class="flex flex-wrap items-center justify-end gap-1">
						{#if net.reachable}
							{#each net.pins as p}
								<button
									type="button"
									onclick={() => onSelectPin(p)}
									class="rounded border border-black/15 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-black hover:border-[#16A34A] hover:bg-[#DCFCE7] cursor-pointer"
								>
									P{p}
								</button>
							{/each}
						{:else}
							<span class="rounded border border-black/15 bg-black/5 px-2 py-0.5 font-mono text-[10px] text-black/60">
								Unreached ({net.note})
							</span>
						{/if}
					</div>
				</div>
			{/each}
		</div>
	</section>
</div>
