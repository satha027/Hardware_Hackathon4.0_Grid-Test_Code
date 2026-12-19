<script>
	import {
		Cpu,
		Upload,
		Play,
		Lock,
		Unlock,
		Wifi,
		CheckCircle2,
		Loader2,
		Layers,
		FileCode2,
		Compass,
		Box,
		Activity
	} from '@lucide/svelte';

	/**
	 * @type {{
	 *   presets: import('#lib/data/gridtest.js').BoardPreset[],
	 *   selectedPresetId: string,
	 *   lidClosed: boolean,
	 *   isScanning: boolean,
	 *   servoState: string,
	 *   onSelectPreset: (id: string) => void,
	 *   onToggleLid: () => void,
	 *   onRunScan: () => void,
	 *   onUploadGerber: (file: File) => void
	 * }}
	 */
	let {
		presets,
		selectedPresetId,
		lidClosed,
		isScanning,
		servoState,
		onSelectPreset,
		onToggleLid,
		onRunScan,
		onUploadGerber
	} = $props();

	/** @type {HTMLInputElement | null} */
	let fileInput = $state(null);

	/** @param {Event} e */
	function handleFileChange(e) {
		const target = /** @type {HTMLInputElement} */ (e.currentTarget);
		const file = target.files?.[0];
		if (file) {
			onUploadGerber(file);
			target.value = '';
		}
	}
</script>

<header class="sticky top-0 z-30 border-b border-[#dfe4e1] bg-white">
	<div class="mx-auto flex max-w-360 flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
		<!-- Brand + Navigation -->
		<div class="flex flex-wrap items-center gap-4">
			<a href="/" class="flex items-center gap-2.5">
				<div class="flex h-8 w-8 items-center justify-center rounded-md bg-[#111613] text-[#4ade80]">
					<Layers class="h-4 w-4" />
				</div>
				<div class="leading-tight">
					<div class="text-sm font-bold tracking-tight text-[#111613]">GridTest</div>
					<div class="font-mono text-[10px] text-[#647069]">8×8 Bare-PCB Fixture</div>
				</div>
			</a>

			<nav class="flex items-center gap-0.5 rounded-md border border-[#dfe4e1] bg-[#f4f6f5] p-0.5 text-xs font-medium">
				<a href="/" class="rounded px-2.5 py-1 bg-white text-[#111613] shadow-2xs">
					Dashboard
				</a>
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
				<a href="/test" class="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
					<Activity class="h-3.5 w-3.5" />
					Live Test
				</a>
			</nav>
		</div>

		<!-- Controls -->
		<div class="flex flex-wrap items-center gap-2">
			<div class="flex items-center gap-1.5 rounded-md border border-[#dfe4e1] bg-[#f6f8f7] px-2.5 py-1.5">
				<span class="font-mono text-[10px] uppercase tracking-wider text-[#647069]">Board</span>
				<select
					value={selectedPresetId}
					onchange={(e) => onSelectPreset(e.currentTarget.value)}
					class="bg-transparent text-xs font-semibold text-[#111613] focus:outline-none cursor-pointer"
				>
					{#each presets as preset}
						<option value={preset.id}>{preset.name}</option>
					{/each}
				</select>
			</div>

			<input
				bind:this={fileInput}
				type="file"
				accept=".zip,.gbr,.drl,.gtl,.gbl,.gto,.gbo,.gts,.gbs,.gko,.gm1,.xln,.pho,.art,.txt"
				onchange={handleFileChange}
				class="hidden"
			/>
			<button
				type="button"
				onclick={() => fileInput?.click()}
				class="inline-flex items-center gap-1.5 rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111613] transition hover:bg-[#f4f6f5] cursor-pointer"
			>
				<Upload class="h-3.5 w-3.5 text-[#525c56]" />
				Import Gerber
			</button>

			<button
				type="button"
				onclick={onToggleLid}
				class="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer {lidClosed
					? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#15803d]'
					: 'border-[#fecaca] bg-[#fef2f2] text-[#b91c1c]'}"
			>
				{#if lidClosed}
					<Lock class="h-3.5 w-3.5" />
					Lid Closed
				{:else}
					<Unlock class="h-3.5 w-3.5" />
					Lid Open
				{/if}
			</button>

			<button
				type="button"
				disabled={!lidClosed || isScanning}
				onclick={onRunScan}
				class="inline-flex items-center gap-1.5 rounded-md bg-[#16a34a] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#15803d] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
			>
				{#if isScanning}
					<Loader2 class="h-3.5 w-3.5 animate-spin" />
					Scanning…
				{:else}
					<Play class="h-3.5 w-3.5 fill-current" />
					Run Scan
				{/if}
			</button>
		</div>
	</div>

	<!-- Slim Hardware Status Bar -->
	<div class="border-t border-[#ecefef] bg-[#f8f9f8]">
		<div class="mx-auto flex max-w-360 flex-wrap items-center justify-between gap-2 px-4 py-1.5 font-mono text-[11px] text-[#525c56] sm:px-6">
			<div class="flex flex-wrap items-center gap-4">
				<span class="inline-flex items-center gap-1.5">
					<span class="h-1.5 w-1.5 rounded-full bg-[#16a34a]"></span>
					<Wifi class="h-3 w-3 text-[#647069]" />
					3× ESP32-C6 online
				</span>
				<span class="inline-flex items-center gap-1.5">
					<Cpu class="h-3 w-3 text-[#647069]" />
					I2C 0x25–0x27 · 24 ch
				</span>
				<span class="inline-flex items-center gap-1.5">
					<CheckCircle2 class="h-3 w-3 text-[#647069]" />
					2.2 kΩ guard · 64/64
				</span>
			</div>

			<div class="text-[#525c56]">
				Gate:
				<span
					class="font-semibold {servoState === 'PASS_TRAY'
						? 'text-[#15803d]'
						: servoState === 'FAIL_TRAY'
							? 'text-[#dc2626]'
							: 'text-[#111613]'}"
				>
					{servoState === 'PASS_TRAY'
						? 'PASS TRAY'
						: servoState === 'FAIL_TRAY'
							? 'FAIL TRAY'
							: 'NEUTRAL'}
				</span>
			</div>
		</div>
	</div>
</header>
