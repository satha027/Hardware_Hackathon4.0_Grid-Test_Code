<script>
	import { onDestroy } from 'svelte';
	import AssemblySimulator from '$lib/AssemblySimulator.svelte';
	import { MACHINE, PCB_PRESETS, PART_CATALOG } from '$lib/machineSpec.js';

	let simRef = $state(null);

	// Kinematic axis states
	let zCarr = $state(60.0);
	let yBed = $state(0.0);
	let thetaServo = $state(0);
	let zLift = $state(0.0);
	let plateSlideY = $state(0.0);

	// Configurable PCB size (square & rectangular)
	let pcbW = $state(45);
	let pcbH = $state(50);

	// View / Inspection toggles
	let showHardware = $state(true);
	let xray = $state(false);
	let acrylicPlate = $state(true);
	let explode = $state(0.0);
	let activeTab = $state('controls'); // 'controls' | 'parts'

	// Simulation sequence state
	let simMode = $state('idle'); // 'idle' | 'cycle' | 'plate_demo'
	let simStatus = $state('Ready — drag any axis or run an automated test cycle');
	let simRaf = 0;

	// Derived physical readouts & clearances
	let pinTipZ = $derived(
		zCarr + MACHINE.POS.HOLDER_Z_REL + MACHINE.POS.TESTER_Z_REL - MACHINE.TESTER_HEADER_HEIGHT_MM
	);
	let dutTopZ = $derived(
		MACHINE.POS.PLATE_Z +
			zLift +
			MACHINE.PLATE_THICKNESS_MM +
			MACHINE.DUT_THICKNESS_MM +
			MACHINE.DUT_HEADER_HEIGHT_MM
	);
	let pinGapMm = $derived(pinTipZ - dutTopZ);
	let clampTopZ = $derived(
		MACHINE.POS.PLATE_Z + zLift + MACHINE.PLATE_THICKNESS_MM + MACHINE.CLAMP_HEIGHT_MM
	);
	let testerBottomZ = $derived(zCarr + MACHINE.POS.HOLDER_Z_REL + MACHINE.POS.TESTER_Z_REL);
	let clampClearanceMm = $derived(testerBottomZ - clampTopZ);

	let contactActive = $derived(
		zLift < 0.15 && Math.abs(plateSlideY) < 0.5 && pinGapMm <= 0.08 && pinGapMm >= -0.6
	);
	let plateLocked = $derived(zLift < 0.15 && Math.abs(plateSlideY) < 0.5);
	let collisionRisk = $derived(clampClearanceMm < 0 || pinGapMm < -0.5);

	let vScrewTurns = $derived(((zCarr - MACHINE.Z_IDLE_MM) / MACHINE.LEAD_PITCH_MM).toFixed(2));
	let hScrewTurns = $derived((yBed / MACHINE.LEAD_PITCH_MM).toFixed(2));

	function stopSim() {
		if (simRaf) {
			cancelAnimationFrame(simRaf);
			simRaf = 0;
		}
		simMode = 'idle';
	}

	function runTimeline(modeName, keyframes) {
		stopSim();
		simMode = modeName;
		let idx = 0;
		let segStart = performance.now();
		let fromState = { zCarr, yBed, thetaServo, zLift, plateSlideY };

		const step = (now) => {
			if (simMode !== modeName) return;
			const kf = keyframes[idx];
			const u = Math.min(1, (now - segStart) / kf.ms);
			const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;

			simStatus = kf.label;
			if (kf.zCarr !== undefined) zCarr = fromState.zCarr + (kf.zCarr - fromState.zCarr) * ease;
			if (kf.yBed !== undefined) yBed = fromState.yBed + (kf.yBed - fromState.yBed) * ease;
			if (kf.thetaServo !== undefined)
				thetaServo = fromState.thetaServo + (kf.thetaServo - fromState.thetaServo) * ease;
			if (kf.zLift !== undefined) zLift = fromState.zLift + (kf.zLift - fromState.zLift) * ease;
			if (kf.plateSlideY !== undefined)
				plateSlideY = fromState.plateSlideY + (kf.plateSlideY - fromState.plateSlideY) * ease;

			if (u >= 1) {
				idx += 1;
				if (idx >= keyframes.length) {
					simMode = 'idle';
					simStatus = kf.doneMsg || 'Cycle complete';
					return;
				}
				segStart = now;
				fromState = { zCarr, yBed, thetaServo, zLift, plateSlideY };
			}
			simRaf = requestAnimationFrame(step);
		};
		simRaf = requestAnimationFrame(step);
	}

	function startTestCycle() {
		explode = 0;
		runTimeline('cycle', [
			{
				ms: 550,
				zCarr: Math.max(zCarr, 68),
				zLift: 0,
				plateSlideY: 0,
				label: '1/6 Homing Z carriage & snapping magnetic plate...'
			},
			{
				ms: 750,
				yBed: -6.0,
				thetaServo: 0,
				label: '2/6 Driving Y-stage horizontal lead screw (-6.0 mm)...'
			},
			{
				ms: 650,
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '3/6 Probing upper 8×8 male pins DOWN onto clean PCB...'
			},
			{
				ms: 800,
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '4/6 Pin contact active — testing 8×8 pads (64/64 PASS)'
			},
			{
				ms: 550,
				zCarr: 66.0,
				label: '5/6 Retracting probe head & indexing Y (+12 mm) + Servo (90°)...'
			},
			{
				ms: 800,
				yBed: 6.0,
				thetaServo: 90,
				label: '5/6 Indexing Y stage (+6.0 mm) & rotating MG90S servo (90°)...'
			},
			{
				ms: 650,
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '6/6 Second pass 8×8 probe contact (PASS) -> retracting...'
			},
			{ ms: 650, zCarr: MACHINE.Z_CONTACT_MM, label: '6/6 Reading pass #2...' },
			{
				ms: 650,
				zCarr: 60.0,
				yBed: 0.0,
				thetaServo: 0,
				doneMsg: 'Auto probe cycle passed — returned to neutral home.'
			}
		]);
	}

	function toggleMagneticLiftDemo() {
		explode = 0;
		if (zLift > 2) {
			runTimeline('plate_demo', [
				{
					ms: 600,
					zCarr: Math.max(zCarr, 76),
					plateSlideY: 0,
					label: 'Aligning plate over 07a diamond locating keys...'
				},
				{ ms: 550, zLift: 0, label: 'Dropping 07b onto N35 magnets (4 × Ø3×1.5 mm lock)...' },
				{ ms: 550, zCarr: 60.0, doneMsg: 'Magnetic plate snapped onto 07a base.' }
			]);
		} else {
			runTimeline('plate_demo', [
				{ ms: 550, zCarr: 84, label: 'Raising upper 8×8 header to safe clearance...' },
				{
					ms: 650,
					zLift: 24,
					plateSlideY: 16,
					label: 'Lifting 3mm magnetic plate off 07a base...',
					doneMsg: 'Plate lifted — inspect N35 magnets & diamond pins.'
				}
			]);
		}
	}

	function resetHome() {
		stopSim();
		zCarr = 60.0;
		yBed = 0.0;
		thetaServo = 0;
		zLift = 0.0;
		plateSlideY = 0.0;
		explode = 0.0;
		pcbW = 45;
		pcbH = 50;
		simStatus = 'Reset to assembly home';
		simRef?.setView('iso');
	}

	function selectPreset(preset) {
		pcbW = preset.w;
		pcbH = preset.h;
	}

	onDestroy(() => stopSim());
</script>

<div
	class="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100 lg:flex-row"
>
	<!-- Main 3D Simulation Viewport -->
	<main class="relative h-[56vh] min-h-[340px] flex-1 lg:h-full">
		<AssemblySimulator
			bind:this={simRef}
			{zCarr}
			{yBed}
			{thetaServo}
			{zLift}
			{plateSlideY}
			{pcbW}
			{pcbH}
			{showHardware}
			{xray}
			{acrylicPlate}
			{explode}
			{contactActive}
		/>

		<!-- Top HUD Overlay -->
		<div
			class="pointer-events-none absolute top-3 right-3 left-3 flex flex-wrap items-start justify-between gap-2"
		>
			<div
				class="pointer-events-auto rounded-xl border border-slate-800/90 bg-slate-900/80 px-3.5 py-2.5 backdrop-blur-md"
			>
				<div class="flex items-center gap-2">
					<span class="inline-block h-2 w-2 rounded-full bg-emerald-400"></span>
					<h1 class="text-sm font-semibold tracking-tight text-slate-100">
						PCB Connecting Testing Machine
					</h1>
				</div>
				<p class="mt-0.5 font-mono text-[11px] text-slate-400">{simStatus}</p>
			</div>

			<!-- Quick Camera Presets -->
			<div
				class="pointer-events-auto flex flex-wrap items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-900/80 p-1 backdrop-blur-md"
			>
				{#each [['iso', 'Iso'], ['bed', 'Bed & Clamps'], ['front', 'Front'], ['side', 'Side'], ['top', 'Top']] as [vid, label]}
					<button
						type="button"
						onclick={() => simRef?.setView(vid)}
						class="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
					>
						{label}
					</button>
				{/each}
			</div>
		</div>

		<!-- Bottom Telemetry Strip -->
		<div
			class="pointer-events-none absolute right-3 bottom-3 left-3 flex flex-wrap items-center justify-between gap-2"
		>
			<div
				class="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/90 bg-slate-900/85 px-3 py-2 font-mono text-xs backdrop-blur-md"
			>
				<span class="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
					Z: {zCarr.toFixed(1)} mm
				</span>
				<span class="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
					Y: {yBed >= 0 ? '+' : ''}{yBed.toFixed(1)} mm
				</span>
				<span class="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
					Servo: {thetaServo.toFixed(0)}°
				</span>
				<span class="rounded bg-slate-800 px-2 py-0.5 text-slate-300">PCB: {pcbW}×{pcbH} mm</span>
			</div>

			<div
				class="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/90 bg-slate-900/85 px-3 py-2 font-mono text-xs backdrop-blur-md"
			>
				{#if contactActive}
					<span
						class="flex items-center gap-1.5 rounded bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300"
					>
						<span class="h-2 w-2 animate-pulse rounded-full bg-emerald-400"></span>
						PIN CONTACT ACTIVE
					</span>
				{:else if collisionRisk}
					<span class="rounded bg-rose-500/25 px-2 py-0.5 font-semibold text-rose-300">
						COLLISION ({clampClearanceMm.toFixed(1)} mm)
					</span>
				{:else}
					<span class="rounded bg-slate-800 px-2 py-0.5 text-sky-300">
						Pin Gap: {pinGapMm.toFixed(1)} mm
					</span>
				{/if}

				<span
					class={`rounded px-2 py-0.5 ${plateLocked ? 'bg-cyan-500/20 text-cyan-300' : 'bg-amber-500/20 text-amber-300'}`}
				>
					{plateLocked ? '07b Magnetic Lock: ON' : `07b Lifted +${zLift.toFixed(0)} mm`}
				</span>
			</div>
		</div>
	</main>

	<!-- Right Control Panel -->
	<aside
		class="flex h-[44vh] w-full flex-col border-t border-slate-800 bg-slate-900/95 lg:h-full lg:w-[370px] lg:border-t-0 lg:border-l"
	>
		<!-- Tabs + Primary Actions -->
		<div class="flex items-center justify-between border-b border-slate-800 px-4 py-3">
			<div class="flex gap-1 rounded-lg bg-slate-950 p-1">
				<button
					type="button"
					onclick={() => (activeTab = 'controls')}
					class={`rounded-md px-3 py-1 text-xs font-medium transition ${activeTab === 'controls' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'}`}
				>
					Simulator
				</button>
				<button
					type="button"
					onclick={() => (activeTab = 'parts')}
					class={`rounded-md px-3 py-1 text-xs font-medium transition ${activeTab === 'parts' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'}`}
				>
					Parts & Specs
				</button>
			</div>

			<button
				type="button"
				onclick={resetHome}
				class="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white"
			>
				Reset
			</button>
		</div>

		<div class="flex-1 space-y-4 overflow-y-auto p-4">
			{#if activeTab === 'controls'}
				<!-- Sequence Actions -->
				<div class="grid grid-cols-2 gap-2">
					<button
						type="button"
						onclick={() => (simMode === 'cycle' ? stopSim() : startTestCycle())}
						class={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
							simMode === 'cycle'
								? 'bg-rose-600 text-white hover:bg-rose-500'
								: 'bg-sky-500 text-slate-950 hover:bg-sky-400'
						}`}
					>
						{simMode === 'cycle' ? 'Stop Cycle' : 'Run Probe Cycle'}
					</button>
					<button
						type="button"
						onclick={toggleMagneticLiftDemo}
						class="rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
					>
						{zLift > 2 ? 'Snap 07b Plate' : 'Lift 07b Plate'}
					</button>
				</div>

				<!-- Stepper & Servo Kinematics -->
				<section class="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
					<h2 class="text-xs font-semibold tracking-wider text-slate-400 uppercase">
						Axis Kinematics
					</h2>

					<div>
						<div class="mb-1 flex justify-between text-xs">
							<span class="text-slate-300">Z Carriage (28BYJ-48 + Screw 02)</span>
							<span class="font-mono text-sky-300">{zCarr.toFixed(1)} mm ({vScrewTurns} rev)</span>
						</div>
						<input
							type="range"
							min={MACHINE.Z_MIN_MM}
							max={MACHINE.Z_MAX_MM}
							step="0.5"
							bind:value={zCarr}
							oninput={stopSim}
							class="h-1.5 w-full cursor-pointer accent-sky-400"
						/>
						<div class="mt-1 flex justify-between text-[10px] text-slate-500">
							<span>Probe Contact ({MACHINE.Z_CONTACT_MM} mm)</span>
							<span>Max Top ({MACHINE.Z_MAX_MM} mm)</span>
						</div>
					</div>

					<div>
						<div class="mb-1 flex justify-between text-xs">
							<span class="text-slate-300">Y Stage (28BYJ-48 + Screw 06)</span>
							<span class="font-mono text-sky-300">
								{yBed >= 0 ? '+' : ''}{yBed.toFixed(1)} mm ({hScrewTurns} rev)
							</span>
						</div>
						<input
							type="range"
							min={MACHINE.Y_MIN_MM}
							max={MACHINE.Y_MAX_MM}
							step="0.5"
							bind:value={yBed}
							oninput={stopSim}
							class="h-1.5 w-full cursor-pointer accent-sky-400"
						/>
					</div>

					<div>
						<div class="mb-1 flex justify-between text-xs">
							<span class="text-slate-300">MG90S Rotary Head</span>
							<span class="font-mono text-amber-300">{thetaServo.toFixed(0)}°</span>
						</div>
						<input
							type="range"
							min={MACHINE.SERVO_MIN_DEG}
							max={MACHINE.SERVO_MAX_DEG}
							step="1"
							bind:value={thetaServo}
							oninput={stopSim}
							class="h-1.5 w-full cursor-pointer accent-amber-400"
						/>
					</div>
				</section>

				<!-- Magnetic Plate & Universal PCB Fixture -->
				<section class="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
					<h2 class="text-xs font-semibold tracking-wider text-slate-400 uppercase">
						07b Laser Plate & PCB Size
					</h2>

					<div>
						<div class="mb-1 flex justify-between text-xs">
							<span class="text-slate-300">Magnetic Lift-Off (4× N35 Ø3×1.5)</span>
							<span class="font-mono text-cyan-300">+{zLift.toFixed(1)} mm</span>
						</div>
						<input
							type="range"
							min="0"
							max={MACHINE.LIFT_MAX_MM}
							step="0.5"
							bind:value={zLift}
							oninput={stopSim}
							class="h-1.5 w-full cursor-pointer accent-cyan-400"
						/>
					</div>

					<div>
						<div class="mb-1.5 text-xs text-slate-300">DUT PCB Shape Presets (Center-Aligned)</div>
						<div class="grid grid-cols-3 gap-1.5">
							{#each PCB_PRESETS as preset}
								<button
									type="button"
									onclick={() => selectPreset(preset)}
									class={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
										pcbW === preset.w && pcbH === preset.h
											? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
											: 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
									}`}
								>
									{preset.label}
								</button>
							{/each}
						</div>
					</div>

					<div class="grid grid-cols-2 gap-3">
						<div>
							<div class="mb-1 flex justify-between text-[11px] text-slate-300">
								<span>Width (X)</span>
								<span class="font-mono">{pcbW} mm</span>
							</div>
							<input
								type="range"
								min="22"
								max="52"
								step="1"
								bind:value={pcbW}
								class="h-1.5 w-full cursor-pointer accent-emerald-400"
							/>
						</div>
						<div>
							<div class="mb-1 flex justify-between text-[11px] text-slate-300">
								<span>Length (Y)</span>
								<span class="font-mono">{pcbH} mm</span>
							</div>
							<input
								type="range"
								min="20"
								max="50"
								step="1"
								bind:value={pcbH}
								class="h-1.5 w-full cursor-pointer accent-emerald-400"
							/>
						</div>
					</div>
				</section>

				<!-- Inspection Controls -->
				<section class="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
					<h2 class="text-xs font-semibold tracking-wider text-slate-400 uppercase">
						Inspection & Cutaway
					</h2>

					<div>
						<div class="mb-1 flex justify-between text-xs">
							<span class="text-slate-300">Exploded View</span>
							<span class="font-mono text-slate-300">{Math.round(explode * 100)}%</span>
						</div>
						<input
							type="range"
							min="0"
							max="1"
							step="0.02"
							bind:value={explode}
							oninput={stopSim}
							class="h-1.5 w-full cursor-pointer accent-slate-300"
						/>
					</div>

					<div class="grid grid-cols-3 gap-2 pt-1 text-[11px]">
						<label
							class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1.5"
						>
							<input type="checkbox" bind:checked={xray} class="accent-sky-400" />
							<span>X-Ray</span>
						</label>
						<label
							class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1.5"
						>
							<input type="checkbox" bind:checked={acrylicPlate} class="accent-cyan-400" />
							<span>Acrylic 07b</span>
						</label>
						<label
							class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1.5"
						>
							<input type="checkbox" bind:checked={showHardware} class="accent-amber-400" />
							<span>Hardware</span>
						</label>
					</div>
				</section>
			{:else}
				<!-- Parts & Hardware BOM -->
				<div class="space-y-2">
					<p class="text-xs text-slate-400">
						Loaded directly from SolidWorks `.STL` exports (`1:1` mm). Pitch = `20 mm/rev` (4-start
						quad helical), bearings = `2× 685ZZ`, magnets = `4× Ø3.0×1.5 mm N35`.
					</p>
					{#each PART_CATALOG as item}
						<div
							class="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
						>
							<div>
								<div class="font-medium text-slate-200">{item.code} · {item.name}</div>
								<div class="text-[11px] text-slate-400">{item.method}</div>
							</div>
							<span class="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-300">
								×{item.qty}
							</span>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</aside>
</div>
