<script>
	import { onMount, onDestroy } from 'svelte';
	import AssemblySimulator from '#lib/components/AssemblySimulator.svelte';
	import { MACHINE, PCB_PRESETS, PART_CATALOG } from '#lib/data/machineSpec.js';
	import { HardwareBridge } from '#lib/utils/hardwareBridge.js';
	import {
		Box,
		Compass,
		FileCode2,
		Play,
		Square,
		RotateCcw,
		Layers,
		Usb,
		OctagonAlert,
		ArrowLeftRight,
		Activity
	} from '@lucide/svelte';

	/** @type {AssemblySimulator | null} */
	let simRef = $state(null);

	// Kinematic axis states (actual 3D physical position)
	let zCarr = $state(60.0);
	let yBed = $state(0.0);
	let thetaServo = $state(0);
	let zLift = $state(0.0);
	let plateSlideY = $state(0.0);

	// Target outline states (moved while dragging sliders; real 3D moves at motor RPM on release)
	let targetZCarr = $state(60.0);
	let targetYBed = $state(0.0);
	let targetThetaServo = $state(0);
	let targetZLift = $state(0.0);
	let isDraggingTarget = $state(false);
	let showTargetGhost = $derived(
		isDraggingTarget ||
			Math.abs(targetZCarr - zCarr) > 0.05 ||
			Math.abs(targetYBed - yBed) > 0.05 ||
			Math.abs(targetThetaServo - thetaServo) > 0.5 ||
			Math.abs(targetZLift - zLift) > 0.05
	);

	// Configurable PCB size (square & rectangular)
	let pcbW = $state(45);
	let pcbH = $state(50);

	// Calibrated axis soft limits (editable & persisted in localStorage + server DB)
	let zMin = $state(MACHINE.Z_MIN_MM);
	let zMax = $state(MACHINE.Z_MAX_MM);
	let yMin = $state(MACHINE.Y_MIN_MM);
	let yMax = $state(MACHINE.Y_MAX_MM);

	// View / Inspection toggles
	let showHardware = $state(true);
	let xray = $state(false);
	let acrylicPlate = $state(true);
	let explode = $state(0.0);
	/** @type {'controls' | 'bridge' | 'parts'} */
	let activeTab = $state('controls');

	// Real 3D Hardware Bridge state
	/** @type {'disconnected' | 'connecting' | 'connected' | 'error'} */
	let bridgeState = $state('disconnected');
	let bridgeUrl = $state('ws://localhost:8768');
	let bridgeInfo = $state('Offline — simulation mode');
	let syncHardware = $state(true);
	/** @type {{ board_id: number, role: string, ip: string, fw: string }[]} */
	let onlineBoards = $state([]);
	/** @type {{ ts: string, dir: 'tx' | 'rx' | 'sys', line: string }[]} */
	let bridgeLogs = $state([]);
	let applyingRemoteTelemetry = false;

	let hasLocalState = false;

	const bridge = new HardwareBridge({
		onStateChange: (next, info) => {
			bridgeState = next;
			bridgeInfo = info ?? next;
			if (next !== 'connected') {
				onlineBoards = [];
			} else if (hasLocalState) {
				void bridge.sendCommand({ cmd: 'SET_POS', z_mm: zCarr, y_mm: yBed });
				void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 1, invert: invertZDir ? 1 : 0 });
				void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 3, invert: invertYDir ? 1 : 0 });
				void bridge.sendCommand({ cmd: 'SET_SPEED', rpm: stepperRpm });
			}
		},
		onBoardsStatus: (list) => {
			onlineBoards = list;
		},
		onStateSync: (saved) => {
			if (!stateHydrated || hasLocalState) return;
			applyingRemoteTelemetry = true;
			if (typeof saved.zMin === 'number') zMin = saved.zMin;
			if (typeof saved.zMax === 'number' && saved.zMax > zMin) zMax = saved.zMax;
			if (typeof saved.yMin === 'number') yMin = saved.yMin;
			if (typeof saved.yMax === 'number' && saved.yMax > yMin) yMax = saved.yMax;
			if (typeof saved.zCarr === 'number') {
				zCarr = Math.max(zMin, Math.min(zMax, saved.zCarr));
				targetZCarr = zCarr;
			}
			if (typeof saved.yBed === 'number') {
				yBed = Math.max(yMin, Math.min(yMax, saved.yBed));
				targetYBed = yBed;
			}
			if (typeof saved.thetaServo === 'number') {
				thetaServo = Math.max(MACHINE.SERVO_MIN_DEG, Math.min(MACHINE.SERVO_MAX_DEG, saved.thetaServo));
				targetThetaServo = thetaServo;
			}
			if (typeof saved.zLift === 'number') {
				zLift = Math.max(0, Math.min(MACHINE.LIFT_MAX_MM, saved.zLift));
				targetZLift = zLift;
			}
			if (typeof saved.stepperRpm === 'number') stepperRpm = saved.stepperRpm;
			if (typeof saved.invertZDir === 'boolean') invertZDir = saved.invertZDir;
			if (typeof saved.invertYDir === 'boolean') invertYDir = saved.invertYDir;
			hasLocalState = true;
			applyingRemoteTelemetry = false;
			void bridge.sendCommand({ cmd: 'SET_POS', z_mm: zCarr, y_mm: yBed });
			void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 1, invert: invertZDir ? 1 : 0 });
			void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 3, invert: invertYDir ? 1 : 0 });
			void bridge.sendCommand({ cmd: 'SET_SPEED', rpm: stepperRpm });
		},
		onTelemetry: (tel) => {
			applyingRemoteTelemetry = true;
			if (tel.zCarr !== undefined && !isDraggingTarget && simMode === 'idle') {
				zCarr = Math.max(zMin, Math.min(zMax, tel.zCarr));
				targetZCarr = zCarr;
			}
			if (tel.yBed !== undefined && !isDraggingTarget && simMode === 'idle') {
				yBed = Math.max(yMin, Math.min(yMax, tel.yBed));
				targetYBed = yBed;
			}
			if (tel.thetaServo !== undefined && !isDraggingTarget && simMode === 'idle') {
				thetaServo = Math.max(MACHINE.SERVO_MIN_DEG, Math.min(MACHINE.SERVO_MAX_DEG, tel.thetaServo));
				targetThetaServo = thetaServo;
			}
			if (tel.zLift !== undefined && !isDraggingTarget && simMode === 'idle') {
				zLift = Math.max(0, Math.min(MACHINE.LIFT_MAX_MM, tel.zLift));
				targetZLift = zLift;
			}
			if (tel.message) simStatus = `HW: ${tel.message}`;
			applyingRemoteTelemetry = false;
		},
		onLog: (line, dir) => {
			const ts = new Date().toLocaleTimeString([], { hour12: false });
			bridgeLogs = [{ ts, dir, line }, ...bridgeLogs].slice(0, 40);
		}
	});

	$effect(() => {
		const z = zCarr;
		const y = yBed;
		const th = thetaServo;
		const zl = zLift;
		if (bridgeState === 'connected' && syncHardware && !applyingRemoteTelemetry && !isDraggingTarget && simMode === 'idle') {
			void bridge.sendAxes({ zCarr: z, yBed: y, thetaServo: th, zLift: zl });
		}
	});

	// Simulation sequence state
	/** @type {'idle' | 'cycle' | 'plate_demo'} */
	let simMode = $state('idle');
	let simStatus = $state('Ready — drag any axis or run an automated probe cycle');
	let simRaf = 0;
	let stepperRpm = $state(MACHINE.STEPPER_RPM_DEFAULT);
	let linearSpeedMmPerSec = $derived((stepperRpm * MACHINE.LEAD_PITCH_MM) / 60);
	let invertZDir = $state(false);
	let invertYDir = $state(true);
	let stateHydrated = $state(false);

	const STORAGE_KEY_3D = 'gridtest_3d_state_v1';

	onMount(() => {
		try {
			const raw = localStorage.getItem(STORAGE_KEY_3D);
			if (raw) {
				const saved = JSON.parse(raw);
				if (typeof saved.zMin === 'number') zMin = saved.zMin;
				if (typeof saved.zMax === 'number' && saved.zMax > zMin) zMax = saved.zMax;
				if (typeof saved.yMin === 'number') yMin = saved.yMin;
				if (typeof saved.yMax === 'number' && saved.yMax > yMin) yMax = saved.yMax;
				if (typeof saved.zCarr === 'number') {
					zCarr = Math.max(zMin, Math.min(zMax, saved.zCarr));
					targetZCarr = zCarr;
				}
				if (typeof saved.yBed === 'number') {
					yBed = Math.max(yMin, Math.min(yMax, saved.yBed));
					targetYBed = yBed;
				}
				if (typeof saved.thetaServo === 'number') {
					thetaServo = Math.max(MACHINE.SERVO_MIN_DEG, Math.min(MACHINE.SERVO_MAX_DEG, saved.thetaServo));
					targetThetaServo = thetaServo;
				}
				if (typeof saved.zLift === 'number') {
					zLift = Math.max(0, Math.min(MACHINE.LIFT_MAX_MM, saved.zLift));
					targetZLift = zLift;
				}
				if (typeof saved.stepperRpm === 'number') {
					stepperRpm = Math.max(MACHINE.STEPPER_RPM_MIN, Math.min(MACHINE.STEPPER_RPM_MAX, saved.stepperRpm));
				}
				if (typeof saved.invertZDir === 'boolean') invertZDir = saved.invertZDir;
				if (typeof saved.invertYDir === 'boolean') invertYDir = saved.invertYDir;
				hasLocalState = true;
				simStatus = `Restored last position (Z=${zCarr.toFixed(1)} mm, Y=${yBed.toFixed(1)} mm)`;
			}
		} catch {
			// ignore storage errors
		}
		stateHydrated = true;
		const host = typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
		bridgeUrl = `ws://${host}:8768`;
		bridge.connectWebSocket(bridgeUrl);
	});

	// Persist last axis positions & direction settings to localStorage
	$effect(() => {
		if (!stateHydrated) return;
		try {
			localStorage.setItem(
				STORAGE_KEY_3D,
				JSON.stringify({
					zCarr,
					yBed,
					zMin,
					zMax,
					yMin,
					yMax,
					thetaServo,
					zLift,
					stepperRpm,
					invertZDir,
					invertYDir
				})
			);
		} catch {
			// ignore storage errors
		}
	});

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

	/**
	 * @typedef {{
	 *   dwellMs?: number,
	 *   zCarr?: number,
	 *   yBed?: number,
	 *   thetaServo?: number,
	 *   zLift?: number,
	 *   plateSlideY?: number,
	 *   label?: string,
	 *   doneMsg?: string
	 * }} Keyframe
	 */

	/**
	 * Compute real physical duration (ms) for a keyframe based on 28BYJ-48 RPM and MG90S servo speed.
	 * @param {{ zCarr: number, yBed: number, thetaServo: number, zLift: number, plateSlideY: number }} fromState
	 * @param {Keyframe} kf
	 */
	function computeSegmentMs(fromState, kf) {
		const mmPerSec = Math.max(0.2, linearSpeedMmPerSec);
		const dz = kf.zCarr !== undefined ? Math.abs(kf.zCarr - fromState.zCarr) : 0;
		const dy = kf.yBed !== undefined ? Math.abs(kf.yBed - fromState.yBed) : 0;
		const dLift = kf.zLift !== undefined ? Math.abs(kf.zLift - fromState.zLift) : 0;
		const dSlide = kf.plateSlideY !== undefined ? Math.abs(kf.plateSlideY - fromState.plateSlideY) : 0;
		const dTheta = kf.thetaServo !== undefined ? Math.abs(kf.thetaServo - fromState.thetaServo) : 0;

		const zMs = (dz / mmPerSec) * 1000;
		const yMs = (dy / mmPerSec) * 1000;
		const liftMs = ((dLift + dSlide) / 35) * 1000;
		const servoMs = (dTheta / MACHINE.SERVO_DEG_PER_SEC) * 1000;
		return Math.max(kf.dwellMs ?? 120, zMs, yMs, liftMs, servoMs);
	}

	/**
	 * @param {'cycle' | 'plate_demo'} modeName
	 * @param {Keyframe[]} keyframes
	 */
	function runTimeline(modeName, keyframes) {
		stopSim();
		simMode = modeName;
		let idx = 0;
		let segStart = performance.now();
		let fromState = { zCarr, yBed, thetaServo, zLift, plateSlideY };
		let segDurationMs = computeSegmentMs(fromState, keyframes[0]);

		const sendKeyframeTarget = (/** @type {Keyframe} */ kf) => {
			if (bridgeState === 'connected' && syncHardware) {
				void bridge.sendAxes(
					{
						zCarr: kf.zCarr ?? zCarr,
						yBed: kf.yBed ?? yBed,
						thetaServo: kf.thetaServo ?? thetaServo,
						zLift: kf.zLift ?? zLift
					},
					true
				);
			}
		};
		sendKeyframeTarget(keyframes[0]);

		/** @param {number} now */
		const step = (now) => {
			if (simMode !== modeName) return;
			const kf = keyframes[idx];
			const u = Math.min(1, (now - segStart) / Math.max(1, segDurationMs));

			if (kf.label) simStatus = kf.label;
			if (kf.zCarr !== undefined) zCarr = fromState.zCarr + (kf.zCarr - fromState.zCarr) * u;
			if (kf.yBed !== undefined) yBed = fromState.yBed + (kf.yBed - fromState.yBed) * u;
			if (kf.thetaServo !== undefined) {
				thetaServo = fromState.thetaServo + (kf.thetaServo - fromState.thetaServo) * u;
			}
			if (kf.zLift !== undefined) zLift = fromState.zLift + (kf.zLift - fromState.zLift) * u;
			if (kf.plateSlideY !== undefined) {
				plateSlideY = fromState.plateSlideY + (kf.plateSlideY - fromState.plateSlideY) * u;
			}

			if (u >= 1) {
				idx += 1;
				if (idx >= keyframes.length) {
					simMode = 'idle';
					targetZCarr = zCarr;
					targetYBed = yBed;
					targetThetaServo = thetaServo;
					targetZLift = zLift;
					simStatus = kf.doneMsg ?? 'Cycle complete';
					return;
				}
				segStart = now;
				fromState = { zCarr, yBed, thetaServo, zLift, plateSlideY };
				segDurationMs = computeSegmentMs(fromState, keyframes[idx]);
				sendKeyframeTarget(keyframes[idx]);
			}
			simRaf = requestAnimationFrame(step);
		};
		simRaf = requestAnimationFrame(step);
	}

	function startTestCycle() {
		explode = 0;
		runTimeline('cycle', [
			{
				zCarr: Math.max(zCarr, 68),
				zLift: 0,
				plateSlideY: 0,
				label: `1/6 Homing Z carriage (${stepperRpm} RPM = ${linearSpeedMmPerSec.toFixed(1)} mm/s)...`
			},
			{
				yBed: -6.0,
				thetaServo: 0,
				label: '2/6 Driving Y-stage horizontal lead screw (-6.0 mm)...'
			},
			{
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '3/6 Probing upper 8×8 male pins DOWN onto DUT PCB...'
			},
			{
				dwellMs: 800,
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '4/6 Pin contact active — scanning 8×8 pads (64/64 PASS)'
			},
			{
				zCarr: 66.0,
				label: '5/6 Retracting probe head...'
			},
			{
				yBed: 6.0,
				thetaServo: 90,
				label: '5/6 Indexing Y stage (+6.0 mm) & rotating MG90S servo (90°)...'
			},
			{
				zCarr: MACHINE.Z_CONTACT_MM,
				label: '6/6 Second pass 8×8 probe contact (PASS)...'
			},
			{ dwellMs: 650, zCarr: MACHINE.Z_CONTACT_MM, label: '6/6 Reading pass #2...' },
			{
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
					zCarr: Math.max(zCarr, 76),
					plateSlideY: 0,
					label: 'Aligning plate over 07a diamond locating keys...'
				},
				{ zLift: 0, label: 'Dropping 07b onto N35 magnets (4 × Ø3×1.5 mm lock)...' },
				{ zCarr: 60.0, doneMsg: 'Magnetic plate snapped onto 07a base.' }
			]);
		} else {
			runTimeline('plate_demo', [
				{ zCarr: 84, label: 'Raising upper 8×8 header to safe clearance...' },
				{
					zLift: 24,
					plateSlideY: 16,
					label: 'Lifting 3mm magnetic plate off 07a base...',
					doneMsg: 'Plate lifted — inspect N35 magnets & diamond pins.'
				}
			]);
		}
	}

	function previewTargetDrag() {
		stopSim();
		isDraggingTarget = true;
		simStatus = `Preview outline: Z=${targetZCarr.toFixed(1)} mm, Y=${targetYBed.toFixed(1)} mm, Servo=${targetThetaServo.toFixed(0)}° (release to move @ ${stepperRpm} RPM)`;
	}

	function commitTargetMove() {
		isDraggingTarget = false;
		if (bridgeState === 'connected' && syncHardware) {
			void bridge.sendAxes({
				zCarr: targetZCarr,
				yBed: targetYBed,
				thetaServo: targetThetaServo,
				zLift: targetZLift
			}, true);
		}
		runTimeline('cycle', [
			{
				zCarr: targetZCarr,
				yBed: targetYBed,
				thetaServo: targetThetaServo,
				zLift: targetZLift,
				label: `Moving 3D stage to target @ ${stepperRpm} RPM (${linearSpeedMmPerSec.toFixed(2)} mm/s)...`,
				doneMsg: `Reached target (Z=${targetZCarr.toFixed(1)} mm, Y=${targetYBed.toFixed(1)} mm, Servo=${targetThetaServo.toFixed(0)}°)`
			}
		]);
	}

	function resetHome() {
		stopSim();
		isDraggingTarget = false;
		zCarr = 60.0;
		yBed = 0.0;
		thetaServo = 0;
		zLift = 0.0;
		targetZCarr = 60.0;
		targetYBed = 0.0;
		targetThetaServo = 0;
		targetZLift = 0.0;
		plateSlideY = 0.0;
		explode = 0.0;
		pcbW = 45;
		pcbH = 50;
		simStatus = 'Reset to assembly home';
		simRef?.setView('iso');
		if (bridgeState === 'connected' && syncHardware) {
			void bridge.sendCommand({ cmd: 'HOME' });
		}
	}

	/**
	 * Re-zero current physical Z position without moving the motor.
	 * @param {number} mm
	 * @param {string} label
	 */
	function calibrateZPos(mm, label) {
		stopSim();
		const clamped = Number(Math.max(zMin, Math.min(zMax, mm)).toFixed(1));
		applyingRemoteTelemetry = true;
		zCarr = clamped;
		targetZCarr = clamped;
		applyingRemoteTelemetry = false;
		hasLocalState = true;
		simStatus = `Z calibrated: current physical position set as ${label} (${clamped.toFixed(1)} mm)`;
		void bridge.sendCommand({ cmd: 'SET_POS', z_mm: clamped });
	}

	/**
	 * Re-zero current physical Y position without moving the motor.
	 * @param {number} mm
	 * @param {string} label
	 */
	function calibrateYPos(mm, label) {
		stopSim();
		const clamped = Number(Math.max(yMin, Math.min(yMax, mm)).toFixed(1));
		applyingRemoteTelemetry = true;
		yBed = clamped;
		targetYBed = clamped;
		applyingRemoteTelemetry = false;
		hasLocalState = true;
		simStatus = `Y calibrated: current physical position set as ${label} (${clamped >= 0 ? '+' : ''}${clamped.toFixed(1)} mm)`;
		void bridge.sendCommand({ cmd: 'SET_POS', y_mm: clamped });
	}

	function saveAxisLimits() {
		if (zMax <= zMin) zMax = zMin + 1;
		if (yMax <= yMin) yMax = yMin + 1;
		zCarr = Math.max(zMin, Math.min(zMax, zCarr));
		targetZCarr = Math.max(zMin, Math.min(zMax, targetZCarr));
		yBed = Math.max(yMin, Math.min(yMax, yBed));
		targetYBed = Math.max(yMin, Math.min(yMax, targetYBed));
		hasLocalState = true;
		void bridge.sendCommand({ cmd: 'SET_LIMITS', zMin, zMax, yMin, yMax });
	}

	function toggleZDir() {
		invertZDir = !invertZDir;
		hasLocalState = true;
		simStatus = `Z direction set to ${invertZDir ? 'Inverted' : 'Normal'} (saved & sent to U1)`;
		void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 1, invert: invertZDir ? 1 : 0 });
	}

	function toggleYDir() {
		invertYDir = !invertYDir;
		hasLocalState = true;
		simStatus = `Y direction set to ${invertYDir ? 'Inverted' : 'Normal'} (saved & sent to U3)`;
		void bridge.sendCommand({ cmd: 'SET_DIR', board_id: 3, invert: invertYDir ? 1 : 0 });
	}

	function triggerEmergencyStop() {
		stopSim();
		isDraggingTarget = false;
		targetZCarr = zCarr;
		targetYBed = yBed;
		targetThetaServo = thetaServo;
		targetZLift = zLift;
		simStatus = 'Stopped — motor coils released';
		void bridge.sendEmergencyStop();
	}

	/** @param {{ w: number, h: number }} preset */
	function selectPreset(preset) {
		pcbW = preset.w;
		pcbH = preset.h;
	}

	/** @type {readonly ['iso' | 'bed' | 'front' | 'side' | 'top', string][]} */
	const CAMERA_VIEWS = [
		['iso', 'Iso'],
		['bed', 'Bed & Clamps'],
		['front', 'Front'],
		['side', 'Side'],
		['top', 'Top']
	];

	onDestroy(() => {
		stopSim();
		bridge.disconnect();
	});
</script>

<svelte:head>
	<title>GridTest — 3D CAD Assembly Digital Twin</title>
</svelte:head>

<div class="flex min-h-screen flex-col bg-[#f4f6f5] text-[#111613] lg:h-screen lg:overflow-hidden">
	<!-- Top Bar -->
	<header class="sticky top-0 z-30 shrink-0 border-b border-[#dfe4e1] bg-white">
		<div class="flex h-13 items-center justify-between gap-3 px-4 sm:px-5">
			<div class="flex min-w-0 items-center gap-4">
				<a href="/" class="flex shrink-0 items-center gap-2">
					<div class="flex h-7 w-7 items-center justify-center rounded-md bg-[#111613] text-[#4ade80]">
						<Layers class="h-3.5 w-3.5" />
					</div>
					<span class="text-sm font-bold tracking-tight text-[#111613]">GridTest</span>
				</a>

				<nav class="hidden items-center gap-0.5 rounded-md border border-[#dfe4e1] bg-[#f4f6f5] p-0.5 text-xs font-medium sm:flex">
					<a href="/" class="rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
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
					<a href="/3d" class="inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[#111613] shadow-2xs">
						<Box class="h-3.5 w-3.5 text-[#16a34a]" />
						3D CAD
					</a>
					<a href="/test" class="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[#525c56] transition hover:text-[#111613]">
						<Activity class="h-3.5 w-3.5" />
						Live Test
					</a>
				</nav>
			</div>

			<div class="flex shrink-0 items-center gap-2">
				<span
					class="hidden items-center gap-1.5 font-mono text-[11px] md:inline-flex {bridgeState === 'connected'
						? 'text-[#15803d]'
						: bridgeState === 'error'
							? 'text-[#dc2626]'
							: 'text-[#647069]'}"
				>
					<span
						class="h-1.5 w-1.5 rounded-full {bridgeState === 'connected'
							? 'bg-[#16a34a]'
							: bridgeState === 'error'
								? 'bg-[#dc2626]'
								: 'bg-[#9aa59e]'}"
					></span>
					{bridgeState === 'connected'
						? `Bridge live · ${onlineBoards.length}/3`
						: bridgeState === 'error'
							? 'Bridge offline'
							: 'Sim mode'}
				</span>

				<button
					type="button"
					onclick={resetHome}
					class="inline-flex items-center gap-1.5 rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1 text-xs font-medium text-[#111613] transition hover:bg-[#f4f6f5] cursor-pointer"
				>
					<RotateCcw class="h-3.5 w-3.5 text-[#525c56]" />
					Home
				</button>
			</div>
		</div>
	</header>

	<!-- Workspace -->
	<div class="flex flex-1 flex-col overflow-hidden lg:flex-row">
		<!-- Main 3D Viewport -->
		<main class="relative h-[54vh] min-h-85 flex-1 border-b border-[#dfe4e1] bg-[#eef2ef] lg:h-full lg:border-r lg:border-b-0">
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
				{targetZCarr}
				{targetYBed}
				{targetThetaServo}
				{targetZLift}
				{showTargetGhost}
			/>

			<!-- Minimal Top Overlay -->
			<div class="pointer-events-none absolute top-3 right-3 left-3 flex flex-wrap items-center justify-between gap-2">
				<div class="pointer-events-auto inline-flex max-w-md items-center gap-2 rounded-md border border-[#dfe4e1]/90 bg-white/90 px-2.5 py-1.5 text-[11px] backdrop-blur-sm">
					<span class="h-2 w-2 shrink-0 rounded-full {contactActive ? 'bg-[#16a34a]' : collisionRisk ? 'bg-[#dc2626]' : 'bg-[#111613]'}"></span>
					<span class="truncate font-mono text-[#2d3630]">{simStatus}</span>
				</div>

				<div class="pointer-events-auto flex items-center gap-0.5 rounded-md border border-[#dfe4e1]/90 bg-white/90 p-0.5 backdrop-blur-sm">
					{#each CAMERA_VIEWS as [vid, label]}
						<button
							type="button"
							onclick={() => simRef?.setView(vid)}
							class="rounded px-2 py-1 text-[11px] font-medium text-[#525c56] transition hover:bg-[#111613] hover:text-white cursor-pointer"
						>
							{label}
						</button>
					{/each}
				</div>
			</div>

			<!-- Slim Bottom Coordinate Bar -->
			<div class="pointer-events-none absolute right-3 bottom-3 left-3 flex flex-wrap items-center justify-between gap-2">
				<div class="pointer-events-auto inline-flex items-center divide-x divide-[#dfe4e1] rounded-md border border-[#dfe4e1]/90 bg-white/90 font-mono text-[11px] backdrop-blur-sm">
					<span class="px-2.5 py-1 text-[#525c56]">Z <strong class="text-[#111613]">{zCarr.toFixed(1)}</strong></span>
					<span class="px-2.5 py-1 text-[#525c56]">Y <strong class="text-[#111613]">{yBed >= 0 ? '+' : ''}{yBed.toFixed(1)}</strong></span>
					<span class="px-2.5 py-1 text-[#525c56]">θ <strong class="text-[#111613]">{thetaServo.toFixed(0)}°</strong></span>
					<span class="px-2.5 py-1 text-[#647069]">{pcbW}×{pcbH} mm</span>
				</div>

				<div class="pointer-events-auto inline-flex items-center divide-x divide-[#dfe4e1] rounded-md border border-[#dfe4e1]/90 bg-white/90 font-mono text-[11px] backdrop-blur-sm">
					{#if contactActive}
						<span class="inline-flex items-center gap-1.5 px-2.5 py-1 font-semibold text-[#15803d]">
							<span class="h-1.5 w-1.5 animate-pulse rounded-full bg-[#16a34a]"></span>
							CONTACT
						</span>
					{:else if collisionRisk}
						<span class="px-2.5 py-1 font-semibold text-[#dc2626]">
							COLLISION {clampClearanceMm.toFixed(1)} mm
						</span>
					{:else}
						<span class="px-2.5 py-1 text-[#525c56]">
							Gap <strong class="text-[#111613]">{pinGapMm.toFixed(1)} mm</strong>
						</span>
					{/if}
					<span class="px-2.5 py-1 {plateLocked ? 'text-[#15803d]' : 'text-[#dc2626]'}">
						{plateLocked ? '07b locked' : `07b +${zLift.toFixed(0)} mm`}
					</span>
				</div>
			</div>
		</main>

		<!-- Right Inspector Panel -->
		<aside class="flex h-[46vh] w-full flex-col bg-white lg:h-full lg:w-[348px]">
			<!-- Underline Tabs + E-STOP -->
			<div class="flex shrink-0 items-center justify-between border-b border-[#dfe4e1] px-4">
				<div class="flex items-center gap-4 text-xs font-medium">
					<button
						type="button"
						onclick={() => (activeTab = 'controls')}
						class="border-b-2 py-2.5 transition cursor-pointer {activeTab === 'controls'
							? 'border-[#111613] text-[#111613]'
							: 'border-transparent text-[#647069] hover:text-[#111613]'}"
					>
						Controls
					</button>
					<button
						type="button"
						onclick={() => (activeTab = 'bridge')}
						class="inline-flex items-center gap-1.5 border-b-2 py-2.5 transition cursor-pointer {activeTab === 'bridge'
							? 'border-[#111613] text-[#111613]'
							: 'border-transparent text-[#647069] hover:text-[#111613]'}"
					>
						<span class="h-1.5 w-1.5 rounded-full {bridgeState === 'connected' ? 'bg-[#16a34a]' : 'bg-[#cbd2ce]'}"></span>
						Hardware
					</button>
					<button
						type="button"
						onclick={() => (activeTab = 'parts')}
						class="border-b-2 py-2.5 transition cursor-pointer {activeTab === 'parts'
							? 'border-[#111613] text-[#111613]'
							: 'border-transparent text-[#647069] hover:text-[#111613]'}"
					>
						BOM
					</button>
				</div>

				<button
					type="button"
					onclick={triggerEmergencyStop}
					class="inline-flex items-center gap-1 rounded border border-[#fca5a5] bg-[#fef2f2] px-2 py-1 font-mono text-[10px] font-semibold tracking-wide text-[#dc2626] transition hover:bg-[#dc2626] hover:text-white cursor-pointer"
					title="Emergency Stop"
				>
					<OctagonAlert class="h-3 w-3" />
					STOP
				</button>
			</div>

			<div class="flex-1 overflow-y-auto">
				{#if activeTab === 'controls'}
					<!-- Actions -->
					<div class="grid grid-cols-2 gap-2 border-b border-[#ecefef] px-4 py-3">
						<button
							type="button"
							onclick={() => (simMode === 'cycle' ? triggerEmergencyStop() : startTestCycle())}
							class="inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition cursor-pointer {simMode === 'cycle'
								? 'bg-[#dc2626] text-white hover:bg-[#b91c1c]'
								: 'bg-[#16a34a] text-white hover:bg-[#15803d]'}"
						>
							{#if simMode === 'cycle'}
								<Square class="h-3 w-3 fill-current" />
								Stop Cycle
							{:else}
								<Play class="h-3 w-3 fill-current" />
								Probe Cycle
							{/if}
						</button>
						<button
							type="button"
							onclick={toggleMagneticLiftDemo}
							class="rounded-md border border-[#cfd6d2] bg-white px-3 py-1.5 text-xs font-medium text-[#111613] transition hover:bg-[#f4f6f5] cursor-pointer"
						>
							{zLift > 2 ? 'Snap 07b' : 'Lift 07b'}
						</button>
					</div>

					<!-- Axes -->
					<section class="space-y-4 border-b border-[#ecefef] px-4 py-3.5">
						<div class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
							Axes &amp; Calibration
						</div>

						<!-- Z Axis -->
						<div class="space-y-1.5">
							<div class="flex items-center justify-between gap-2 text-xs">
								<span class="font-medium text-[#111613]">Z Carriage</span>
								<div class="flex items-center gap-1.5">
									<span class="font-mono text-[11px] font-semibold text-[#15803d]">
										{targetZCarr.toFixed(1)} mm <span class="font-normal text-[#647069]">({vScrewTurns}r)</span>
									</span>
									<button
										type="button"
										onclick={toggleZDir}
										class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium transition cursor-pointer {invertZDir
											? 'border-[#fca5a5] bg-[#fef2f2] text-[#dc2626]'
											: 'border-[#dfe4e1] bg-[#f8f9f8] text-[#525c56] hover:border-[#111613] hover:text-[#111613]'}"
										title="Invert Z stepper direction"
									>
										<ArrowLeftRight class="h-2.5 w-2.5" />
										{invertZDir ? 'Inv' : 'Std'}
									</button>
								</div>
							</div>
							<input
								type="range"
								min={zMin}
								max={zMax}
								step="0.5"
								bind:value={targetZCarr}
								oninput={previewTargetDrag}
								onchange={commitTargetMove}
								class="w-full accent-[#16A34A]"
							/>
							<div class="flex items-center justify-between gap-2 pt-0.5">
								<div class="inline-flex overflow-hidden rounded border border-[#dfe4e1] bg-[#f8f9f8] text-[10px] font-medium">
									<button
										type="button"
										onclick={() => calibrateZPos(zMin, 'MIN')}
										class="border-r border-[#dfe4e1] px-2 py-0.5 text-[#525c56] hover:bg-white hover:text-[#111613] cursor-pointer"
										title="Set current physical Z position as Min (no motor move)"
									>
										Min
									</button>
									<button
										type="button"
										onclick={() => calibrateZPos((zMin + zMax) / 2, 'MID')}
										class="border-r border-[#dfe4e1] px-2 py-0.5 text-[#15803d] hover:bg-white cursor-pointer"
										title="Set current physical Z position as Mid (no motor move)"
									>
										Mid
									</button>
									<button
										type="button"
										onclick={() => calibrateZPos(zMax, 'MAX')}
										class="px-2 py-0.5 text-[#525c56] hover:bg-white hover:text-[#111613] cursor-pointer"
										title="Set current physical Z position as Max (no motor move)"
									>
										Max
									</button>
								</div>
								<div class="flex items-center gap-1 font-mono text-[10px] text-[#647069]">
									<input
										type="number"
										step="1"
										aria-label="Z Min mm"
										bind:value={zMin}
										onchange={saveAxisLimits}
										class="w-12 rounded border border-[#dfe4e1] bg-[#f8f9f8] px-1 py-0.5 text-center text-[10px] text-[#111613] focus:border-[#111613] focus:bg-white focus:outline-none"
									/>
									<span>–</span>
									<input
										type="number"
										step="1"
										aria-label="Z Max mm"
										bind:value={zMax}
										onchange={saveAxisLimits}
										class="w-12 rounded border border-[#dfe4e1] bg-[#f8f9f8] px-1 py-0.5 text-center text-[10px] text-[#111613] focus:border-[#111613] focus:bg-white focus:outline-none"
									/>
								</div>
							</div>
						</div>

						<!-- Y Axis -->
						<div class="space-y-1.5">
							<div class="flex items-center justify-between gap-2 text-xs">
								<span class="font-medium text-[#111613]">Y Stage</span>
								<div class="flex items-center gap-1.5">
									<span class="font-mono text-[11px] font-semibold text-[#111613]">
										{targetYBed >= 0 ? '+' : ''}{targetYBed.toFixed(1)} mm <span class="font-normal text-[#647069]">({hScrewTurns}r)</span>
									</span>
									<button
										type="button"
										onclick={toggleYDir}
										class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium transition cursor-pointer {invertYDir
											? 'border-[#fca5a5] bg-[#fef2f2] text-[#dc2626]'
											: 'border-[#dfe4e1] bg-[#f8f9f8] text-[#525c56] hover:border-[#111613] hover:text-[#111613]'}"
										title="Invert Y stepper direction"
									>
										<ArrowLeftRight class="h-2.5 w-2.5" />
										{invertYDir ? 'Inv' : 'Std'}
									</button>
								</div>
							</div>
							<input
								type="range"
								min={yMin}
								max={yMax}
								step="0.5"
								bind:value={targetYBed}
								oninput={previewTargetDrag}
								onchange={commitTargetMove}
								class="w-full"
							/>
							<div class="flex items-center justify-between gap-2 pt-0.5">
								<div class="inline-flex overflow-hidden rounded border border-[#dfe4e1] bg-[#f8f9f8] text-[10px] font-medium">
									<button
										type="button"
										onclick={() => calibrateYPos(yMin, 'MIN')}
										class="border-r border-[#dfe4e1] px-2 py-0.5 text-[#525c56] hover:bg-white hover:text-[#111613] cursor-pointer"
										title="Set current physical Y position as Min (no motor move)"
									>
										Min
									</button>
									<button
										type="button"
										onclick={() => calibrateYPos((yMin + yMax) / 2, 'MID')}
										class="border-r border-[#dfe4e1] px-2 py-0.5 text-[#111613] hover:bg-white cursor-pointer"
										title="Set current physical Y position as Mid (no motor move)"
									>
										Mid
									</button>
									<button
										type="button"
										onclick={() => calibrateYPos(yMax, 'MAX')}
										class="px-2 py-0.5 text-[#525c56] hover:bg-white hover:text-[#111613] cursor-pointer"
										title="Set current physical Y position as Max (no motor move)"
									>
										Max
									</button>
								</div>
								<div class="flex items-center gap-1 font-mono text-[10px] text-[#647069]">
									<input
										type="number"
										step="1"
										aria-label="Y Min mm"
										bind:value={yMin}
										onchange={saveAxisLimits}
										class="w-12 rounded border border-[#dfe4e1] bg-[#f8f9f8] px-1 py-0.5 text-center text-[10px] text-[#111613] focus:border-[#111613] focus:bg-white focus:outline-none"
									/>
									<span>–</span>
									<input
										type="number"
										step="1"
										aria-label="Y Max mm"
										bind:value={yMax}
										onchange={saveAxisLimits}
										class="w-12 rounded border border-[#dfe4e1] bg-[#f8f9f8] px-1 py-0.5 text-center text-[10px] text-[#111613] focus:border-[#111613] focus:bg-white focus:outline-none"
									/>
								</div>
							</div>
						</div>

						<!-- Servo -->
						<div class="space-y-1.5">
							<div class="flex items-center justify-between text-xs">
								<span class="font-medium text-[#111613]">Rotary Servo</span>
								<span class="font-mono text-[11px] font-semibold text-[#dc2626]">{targetThetaServo.toFixed(0)}°</span>
							</div>
							<input
								type="range"
								min={MACHINE.SERVO_MIN_DEG}
								max={MACHINE.SERVO_MAX_DEG}
								step="1"
								bind:value={targetThetaServo}
								oninput={previewTargetDrag}
								onchange={commitTargetMove}
								class="w-full accent-[#DC2626]"
							/>
						</div>

						<!-- Speed -->
						<div class="space-y-1.5 border-t border-[#f0f3f1] pt-3">
							<div class="flex items-center justify-between text-xs">
								<span class="font-medium text-[#111613]">Stepper Speed</span>
								<span class="font-mono text-[11px] font-semibold text-[#15803d]">
									{stepperRpm} RPM <span class="font-normal text-[#647069]">({linearSpeedMmPerSec.toFixed(2)} mm/s)</span>
								</span>
							</div>
							<input
								type="range"
								min={MACHINE.STEPPER_RPM_MIN}
								max={MACHINE.STEPPER_RPM_MAX}
								step="1"
								bind:value={stepperRpm}
								onchange={() => {
									if (bridgeState === 'connected' && syncHardware) {
										void bridge.sendCommand({ cmd: 'SET_SPEED', rpm: stepperRpm });
									}
								}}
								class="w-full accent-[#16A34A]"
							/>
						</div>
					</section>

					<!-- Fixture & PCB Size -->
					<section class="space-y-3 border-b border-[#ecefef] px-4 py-3.5">
						<div class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
							Fixture &amp; PCB
						</div>

						<div class="space-y-1.5">
							<div class="flex items-center justify-between text-xs">
								<span class="font-medium text-[#111613]">Plate Lift (07b)</span>
								<span class="font-mono text-[11px] font-semibold text-[#15803d]">+{targetZLift.toFixed(1)} mm</span>
							</div>
							<input
								type="range"
								min="0"
								max={MACHINE.LIFT_MAX_MM}
								step="0.5"
								bind:value={targetZLift}
								oninput={previewTargetDrag}
								onchange={commitTargetMove}
								class="w-full accent-[#16A34A]"
							/>
						</div>

						<div class="flex flex-wrap gap-1">
							{#each PCB_PRESETS as preset}
								<button
									type="button"
									onclick={() => selectPreset(preset)}
									class="rounded border px-2 py-1 font-mono text-[10px] font-medium transition cursor-pointer {pcbW === preset.w && pcbH === preset.h
										? 'border-[#16a34a] bg-[#f0fdf4] text-[#15803d]'
										: 'border-[#dfe4e1] bg-white text-[#525c56] hover:border-[#111613] hover:text-[#111613]'}"
								>
									{preset.w}×{preset.h}
								</button>
							{/each}
						</div>

						<div class="grid grid-cols-2 gap-3">
							<div class="space-y-1">
								<div class="flex justify-between text-[11px] text-[#525c56]">
									<span>Width</span>
									<span class="font-mono font-semibold text-[#111613]">{pcbW} mm</span>
								</div>
								<input type="range" min="22" max="52" step="1" bind:value={pcbW} class="w-full accent-[#16A34A]" />
							</div>
							<div class="space-y-1">
								<div class="flex justify-between text-[11px] text-[#525c56]">
									<span>Length</span>
									<span class="font-mono font-semibold text-[#111613]">{pcbH} mm</span>
								</div>
								<input type="range" min="20" max="50" step="1" bind:value={pcbH} class="w-full accent-[#16A34A]" />
							</div>
						</div>
					</section>

					<!-- View Options -->
					<section class="space-y-3 px-4 py-3.5">
						<div class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
							View
						</div>

						<div class="space-y-1.5">
							<div class="flex items-center justify-between text-xs">
								<span class="font-medium text-[#111613]">Explode</span>
								<span class="font-mono text-[11px] text-[#525c56]">{Math.round(explode * 100)}%</span>
							</div>
							<input
								type="range"
								min="0"
								max="1"
								step="0.02"
								bind:value={explode}
								oninput={stopSim}
								class="w-full"
							/>
						</div>

						<div class="flex items-center gap-4 pt-0.5 text-xs text-[#525c56]">
							<label class="flex cursor-pointer items-center gap-1.5 hover:text-[#111613]">
								<input type="checkbox" bind:checked={xray} class="accent-[#111613]" />
								X-Ray
							</label>
							<label class="flex cursor-pointer items-center gap-1.5 hover:text-[#111613]">
								<input type="checkbox" bind:checked={acrylicPlate} class="accent-[#16a34a]" />
								07b Plate
							</label>
							<label class="flex cursor-pointer items-center gap-1.5 hover:text-[#111613]">
								<input type="checkbox" bind:checked={showHardware} class="accent-[#dc2626]" />
								Hardware
							</label>
						</div>
					</section>
				{:else if activeTab === 'bridge'}
					<!-- Hardware Connection -->
					<section class="space-y-3 border-b border-[#ecefef] px-4 py-3.5">
						<div class="flex items-center justify-between">
							<span class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
								Bridge Connection
							</span>
							<span
								class="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase {bridgeState === 'connected'
									? 'text-[#15803d]'
									: bridgeState === 'error'
										? 'text-[#dc2626]'
										: 'text-[#647069]'}"
							>
								<span
									class="h-1.5 w-1.5 rounded-full {bridgeState === 'connected'
										? 'bg-[#16a34a]'
										: bridgeState === 'error'
											? 'bg-[#dc2626]'
											: 'bg-[#9aa59e]'}"
								></span>
								{bridgeState}
							</span>
						</div>

						<div class="flex gap-1.5">
							<input
								id="ws-bridge-url"
								type="text"
								bind:value={bridgeUrl}
								class="min-w-0 flex-1 rounded-md border border-[#dfe4e1] bg-[#f8f9f8] px-2.5 py-1.5 font-mono text-xs text-[#111613] focus:border-[#111613] focus:bg-white focus:outline-none"
							/>
							{#if bridgeState === 'connected'}
								<button
									type="button"
									onclick={() => bridge.disconnect()}
									class="shrink-0 rounded-md border border-[#fca5a5] bg-[#fef2f2] px-2.5 py-1.5 text-xs font-medium text-[#dc2626] hover:bg-[#dc2626] hover:text-white cursor-pointer"
								>
									Disconnect
								</button>
							{:else}
								<button
									type="button"
									onclick={() => bridge.connectWebSocket(bridgeUrl)}
									class="shrink-0 rounded-md bg-[#16a34a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803d] cursor-pointer"
								>
									Connect
								</button>
							{/if}
						</div>

						<div class="flex items-center justify-between gap-2">
							<button
								type="button"
								onclick={() => bridge.connectSerial(115200)}
								class="inline-flex items-center gap-1.5 rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111613] hover:bg-[#f4f6f5] cursor-pointer"
							>
								<Usb class="h-3.5 w-3.5 text-[#525c56]" />
								Web Serial
							</button>
							<label class="flex cursor-pointer items-center gap-1.5 text-xs text-[#525c56] hover:text-[#111613]">
								<input type="checkbox" bind:checked={syncHardware} class="accent-[#16a34a]" />
								Live sync 3D
							</label>
						</div>

						<div class="grid grid-cols-2 gap-2 pt-1">
							<button
								type="button"
								disabled={bridgeState !== 'connected'}
								onclick={() => void bridge.sendCommand({ cmd: 'HOME' })}
								class="rounded-md border border-[#cfd6d2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111613] hover:bg-[#f4f6f5] disabled:opacity-40 cursor-pointer"
							>
								Home Axes
							</button>
							<button
								type="button"
								disabled={bridgeState !== 'connected'}
								onclick={() => void bridge.sendCommand({ cmd: 'PROBE_CYCLE' })}
								class="rounded-md bg-[#111613] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#232b26] disabled:opacity-40 cursor-pointer"
							>
								HW Probe
							</button>
						</div>
					</section>

					<!-- Nodes -->
					<section class="space-y-2 border-b border-[#ecefef] px-4 py-3.5">
						<div class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
							ESP32-C6 Nodes
						</div>
						<div class="divide-y divide-[#ecefef] rounded-md border border-[#dfe4e1]">
							{#each [
								{ id: 1, name: 'U1', role: 'Z-Axis · LEDs' },
								{ id: 2, name: 'U2', role: 'Servo · I2C' },
								{ id: 3, name: 'U3', role: 'Y-Axis · Probes' }
							] as b}
								{@const active = onlineBoards.find((ob) => ob.board_id === b.id)}
								<div class="flex items-center justify-between gap-2 px-3 py-2 text-xs">
									<div class="flex min-w-0 items-center gap-2">
										<span class="h-1.5 w-1.5 shrink-0 rounded-full {active ? 'bg-[#16a34a]' : 'bg-[#cbd2ce]'}"></span>
										<div class="min-w-0 leading-tight">
											<div class="font-semibold text-[#111613]">
												{b.name} <span class="font-normal text-[#647069]">· {b.role}</span>
											</div>
											<div class="truncate font-mono text-[10px] text-[#647069]">{active ? active.ip : 'offline'}</div>
										</div>
									</div>
									<button
										type="button"
										disabled={bridgeState !== 'connected' || !active}
										onclick={() => void bridge.sendCommand({ cmd: 'OTA_BOARD', board_id: b.id })}
										class="shrink-0 rounded border border-[#dfe4e1] bg-white px-2 py-0.5 font-mono text-[10px] font-medium text-[#525c56] hover:border-[#111613] hover:text-[#111613] disabled:opacity-35 cursor-pointer"
									>
										OTA
									</button>
								</div>
							{/each}
						</div>
					</section>

					<!-- Terminal Log -->
					<section class="flex flex-col gap-2 px-4 py-3.5">
						<div class="flex items-center justify-between">
							<span class="font-mono text-[10px] font-semibold tracking-wider text-[#647069] uppercase">
								Serial / WS Log
							</span>
							<button
								type="button"
								onclick={() => (bridgeLogs = [])}
								class="text-[11px] text-[#647069] hover:text-[#111613] cursor-pointer"
							>
								Clear
							</button>
						</div>
						<div class="max-h-52 space-y-1 overflow-y-auto rounded-md bg-[#111613] p-2.5 font-mono text-[10px] leading-relaxed text-[#d7dfd9]">
							{#if bridgeLogs.length === 0}
								<div class="text-[#728077]">Waiting for bridge traffic…</div>
							{:else}
								{#each bridgeLogs as entry}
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
					</section>
				{:else}
					<!-- Parts BOM -->
					<div class="divide-y divide-[#ecefef]">
						{#each PART_CATALOG as item}
							<div class="flex items-center justify-between gap-2 px-4 py-2.5 text-xs">
								<div class="min-w-0">
									<div class="truncate font-medium text-[#111613]">
										<span class="font-mono text-[10px] text-[#647069]">{item.code}</span>
										{item.name}
									</div>
									<div class="font-mono text-[10px] text-[#647069]">
										{item.method} · {item.sizeMm} mm
									</div>
								</div>
								<span class="shrink-0 font-mono text-[11px] font-semibold text-[#525c56]">×{item.qty}</span>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</aside>
	</div>
</div>
