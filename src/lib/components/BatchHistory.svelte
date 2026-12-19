<script>
	import { Download, CheckCircle2, XCircle, ClipboardCheck } from '@lucide/svelte';

	/**
	 * @type {{
	 *   history: import('#lib/data/gridtest.js').BatchHistoryRow[],
	 *   onSelectHistoryRow: (row: import('#lib/data/gridtest.js').BatchHistoryRow) => void
	 * }}
	 */
	let { history, onSelectHistoryRow } = $props();

	let filter = $state('ALL');

	// Editable benchmark fields from the GridTest spec
	let benchScanTime = $state('1.40');
	let benchFaultsDetected = $state('2 of 2');
	let benchFalseAlarms = $state('0');
	let benchCoverage = $state('87.5');
	let benchCost = $state('1,850');

	let filteredHistory = $derived(
		filter === 'ALL' ? history : history.filter((item) => item.result === filter)
	);

	let passCount = $derived(history.filter((h) => h.result === 'PASS').length);
	let failCount = $derived(history.filter((h) => h.result === 'FAIL').length);

	function exportCsv() {
		const header = 'BoardID,BoardName,GerberBundle,Timestamp,CoveragePct,ScanTimeSec,Opens,Shorts,Result,Tray\n';
		const rows = history
			.map(
				(r) =>
					`${r.boardId},"${r.boardName}",${r.gerberBundle},${r.timestamp},${r.coveragePct},${r.scanTimeSec},${r.opens},${r.shorts},${r.result},${r.tray}`
			)
			.join('\n');
		const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `gridtest-batch-${new Date().toISOString().slice(0, 10)}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}
</script>

<div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
	<!-- Batch History Table (8 cols) -->
	<section class="rounded-xl border border-black/20 bg-white shadow-sm lg:col-span-8">
		<div class="flex flex-wrap items-center justify-between gap-3 border-b border-black/10 px-4 py-3">
			<div>
				<h2 class="text-sm font-bold text-black">Batch History &amp; Board Records</h2>
				<p class="text-[11px] text-black/60">
					{history.length} boards tested •
					<span class="font-semibold text-[#15803D]">{passCount} Pass</span> /
					<span class="font-semibold text-[#DC2626]">{failCount} Fail</span>
				</p>
			</div>

			<div class="flex items-center gap-2">
				<div class="inline-flex rounded-lg border border-black/20 bg-[#F8FAF9] p-0.5 text-[11px] font-semibold">
					{#each ['ALL', 'PASS', 'FAIL'] as tab}
						<button
							type="button"
							onclick={() => (filter = tab)}
							class="rounded-md px-2.5 py-1 transition cursor-pointer {filter === tab
								? 'bg-black text-white'
								: 'text-black/70 hover:text-black'}"
						>
							{tab}
						</button>
					{/each}
				</div>

				<button
					type="button"
					onclick={exportCsv}
					class="inline-flex items-center gap-1.5 rounded-lg border border-black bg-white px-2.5 py-1.5 text-[11px] font-semibold text-black hover:bg-black/5 cursor-pointer"
				>
					<Download class="h-3.5 w-3.5" />
					Export CSV
				</button>
			</div>
		</div>

		<div class="overflow-x-auto">
			<table class="w-full text-left text-xs">
				<thead class="border-b border-black/10 bg-[#F8FAF9] font-mono text-[10px] uppercase tracking-wider text-black/60">
					<tr>
						<th class="px-4 py-2.5">Board ID</th>
						<th class="px-4 py-2.5">Board / Gerber</th>
						<th class="px-4 py-2.5">Time</th>
						<th class="px-4 py-2.5">Coverage</th>
						<th class="px-4 py-2.5">Scan</th>
						<th class="px-4 py-2.5">Faults</th>
						<th class="px-4 py-2.5">Result</th>
					</tr>
				</thead>
				<tbody class="divide-y divide-black/10">
					{#each filteredHistory as row}
						<tr
							onclick={() => onSelectHistoryRow(row)}
							class="cursor-pointer transition hover:bg-[#F8FAF9]"
						>
							<td class="px-4 py-2.5 font-mono font-bold text-black">{row.boardId}</td>
							<td class="px-4 py-2.5">
								<div class="font-semibold text-black">{row.boardName}</div>
								<div class="font-mono text-[10px] text-black/55">{row.gerberBundle}</div>
							</td>
							<td class="px-4 py-2.5 font-mono text-black/70">{row.timestamp}</td>
							<td class="px-4 py-2.5 font-mono font-semibold text-black">{row.coveragePct}%</td>
							<td class="px-4 py-2.5 font-mono text-black/70">{row.scanTimeSec.toFixed(2)} s</td>
							<td class="px-4 py-2.5 font-mono">
								{#if row.opens + row.shorts === 0}
									<span class="text-[#15803D]">0O / 0S</span>
								{:else}
									<span class="font-bold text-[#DC2626]">{row.opens}O / {row.shorts}S</span>
								{/if}
							</td>
							<td class="px-4 py-2.5">
								{#if row.result === 'PASS'}
									<span class="inline-flex items-center gap-1 rounded-full border border-[#16A34A]/40 bg-[#DCFCE7] px-2 py-0.5 font-mono text-[10px] font-bold text-[#15803D]">
										<CheckCircle2 class="h-3 w-3" />
										PASS
									</span>
								{:else}
									<span class="inline-flex items-center gap-1 rounded-full border border-[#DC2626]/40 bg-[#FEE2E2] px-2 py-0.5 font-mono text-[10px] font-bold text-[#DC2626]">
										<XCircle class="h-3 w-3" />
										FAIL
									</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<!-- Prototype Benchmark Log (4 cols) -->
	<section class="rounded-xl border border-black/20 bg-white shadow-sm lg:col-span-4">
		<div class="flex items-center justify-between border-b border-black/10 px-4 py-3">
			<div class="flex items-center gap-2">
				<ClipboardCheck class="h-4 w-4 text-[#16A34A]" />
				<h2 class="text-sm font-bold text-black">Prototype Benchmark</h2>
			</div>
			<span class="rounded border border-black/15 bg-[#F8FAF9] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-black/60">
				EDITABLE
			</span>
		</div>

		<div class="divide-y divide-black/10 text-xs">
			<div class="flex items-center justify-between px-4 py-2.5">
				<span class="font-medium text-black/70">Full scan time</span>
				<div class="flex items-center gap-1 font-mono font-bold text-black">
					<input
						type="text"
						bind:value={benchScanTime}
						class="w-16 rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 text-right focus:border-black focus:outline-none"
					/>
					<span>s</span>
				</div>
			</div>

			<div class="flex items-center justify-between px-4 py-2.5">
				<span class="font-medium text-black/70">Faults detected</span>
				<input
					type="text"
					bind:value={benchFaultsDetected}
					class="w-20 rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 text-right font-mono font-bold text-[#15803D] focus:border-black focus:outline-none"
				/>
			</div>

			<div class="flex items-center justify-between px-4 py-2.5">
				<span class="font-medium text-black/70">False alarms (repeated runs)</span>
				<input
					type="text"
					bind:value={benchFalseAlarms}
					class="w-16 rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 text-right font-mono font-bold text-black focus:border-black focus:outline-none"
				/>
			</div>

			<div class="flex items-center justify-between px-4 py-2.5">
				<span class="font-medium text-black/70">Coverage on demo boards</span>
				<div class="flex items-center gap-1 font-mono font-bold text-black">
					<input
						type="text"
						bind:value={benchCoverage}
						class="w-16 rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 text-right focus:border-black focus:outline-none"
					/>
					<span>%</span>
				</div>
			</div>

			<div class="flex items-center justify-between px-4 py-2.5">
				<span class="font-medium text-black/70">Total BOM cost</span>
				<div class="flex items-center gap-1 font-mono font-bold text-black">
					<span>₹</span>
					<input
						type="text"
						bind:value={benchCost}
						class="w-20 rounded border border-black/20 bg-[#F8FAF9] px-1.5 py-0.5 text-right focus:border-black focus:outline-none"
					/>
				</div>
			</div>
		</div>
	</section>
</div>
