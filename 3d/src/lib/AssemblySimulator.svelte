<script>
	import { onMount, onDestroy } from 'svelte';
	import { base } from '$app/paths';
	import * as THREE from 'three';
	import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
	import { STLLoader } from 'three/addons/loaders/STLLoader.js';
	import { MACHINE } from './machineSpec.js';

	let {
		zCarr = 52.0,
		yBed = 0.0,
		thetaServo = 0,
		zLift = 0.0,
		plateSlideY = 0.0,
		pcbW = 45,
		pcbH = 50,
		showHardware = true,
		xray = false,
		acrylicPlate = true,
		explode = 0.0,
		contactActive = false
	} = $props();

	let container = $state(null);
	let loadedCount = $state(0);
	let totalModels = 15;
	let loadError = $state('');

	let scene;
	let camera;
	let renderer;
	let controls;
	let rafId = 0;
	let resizeObs;
	let camTransition = null;

	// Dynamic scene graph handles populated after STLs load
	const nodes = {};
	const allMaterials = [];
	const transparentToggleMats = [];
	let plateMat = null;
	let dynamicDutGroup = null;
	let contactPadMesh = null;
	let refDutMesh = null;
	let customDutMesh = null;

	function swEuler(rxDeg, ryDeg, rzDeg) {
		return new THREE.Euler(
			THREE.MathUtils.degToRad(rxDeg),
			THREE.MathUtils.degToRad(ryDeg),
			THREE.MathUtils.degToRad(rzDeg),
			'ZYX'
		);
	}

	function makeMat(opts) {
		const mat = new THREE.MeshStandardMaterial({
			roughness: 0.48,
			metalness: 0.1,
			...opts
		});
		allMaterials.push(mat);
		return mat;
	}

	function loadSTL(loader, url) {
		return new Promise((resolve, reject) => {
			loader.load(
				url,
				(geo) => {
					geo.computeVertexNormals();
					loadedCount += 1;
					resolve(geo);
				},
				undefined,
				(err) => reject(err)
			);
		});
	}

	export function setView(viewName) {
		if (!camera || !controls) return;
		const presets = {
			iso: { pos: [230, 190, 220], target: [48, 52, 0] },
			bed: { pos: [148, 92, 118], target: [80, 32, -yBed] },
			front: { pos: [50, 62, 265], target: [50, 62, 0] },
			side: { pos: [290, 62, 0], target: [50, 62, 0] },
			top: { pos: [50, 285, 0.1], target: [50, 40, 0] }
		};
		const p = presets[viewName] || presets.iso;
		camTransition = {
			startPos: camera.position.clone(),
			startTarget: controls.target.clone(),
			endPos: new THREE.Vector3(...p.pos),
			endTarget: new THREE.Vector3(...p.target),
			t: 0
		};
	}

	function updateTransforms() {
		if (!nodes.carriageGroup) return;
		const ex = explode;

		// 1. Fixed base & caps
		nodes.cap.position.set(
			MACHINE.POS.TOP_CAP[0],
			MACHINE.POS.TOP_CAP[1],
			MACHINE.POS.TOP_CAP[2] + ex * 34
		);
		nodes.brgV.position.set(
			MACHINE.POS.TOP_BRG[0],
			MACHINE.POS.TOP_BRG[1],
			MACHINE.POS.TOP_BRG[2] + ex * 46
		);
		nodes.hCap.position.set(
			MACHINE.POS.H_CAP[0],
			MACHINE.POS.H_CAP[1] + ex * 34,
			MACHINE.POS.H_CAP[2]
		);
		nodes.brgH.position.set(
			MACHINE.POS.H_BRG[0],
			MACHINE.POS.H_BRG[1] + ex * 48,
			MACHINE.POS.H_BRG[2]
		);
		nodes.vMotor.position.set(
			MACHINE.POS.V_MOTOR[0],
			MACHINE.POS.V_MOTOR[1],
			MACHINE.POS.V_MOTOR[2] - ex * 28
		);
		nodes.hMotor.position.set(
			MACHINE.POS.H_MOTOR[0],
			MACHINE.POS.H_MOTOR[1] - ex * 30,
			MACHINE.POS.H_MOTOR[2]
		);

		// 2. Vertical lead screw + Z carriage + rotary tester head
		nodes.vScrewPivot.position.set(
			MACHINE.POS.V_SCREW[0],
			MACHINE.POS.V_SCREW[1],
			MACHINE.POS.V_SCREW[2] + ex * 16
		);
		nodes.vScrewPivot.rotation.z =
			(2 * Math.PI * (zCarr - MACHINE.Z_IDLE_MM)) / MACHINE.LEAD_PITCH_MM;

		nodes.carriageGroup.position.set(-ex * 18, 0, zCarr);
		nodes.servo.position.set(80, 0, MACHINE.POS.SERVO_Z_REL + ex * 22);
		nodes.servoHeadPivot.position.set(80, 0, MACHINE.POS.HOLDER_Z_REL - ex * 8);
		nodes.servoHeadPivot.rotation.z = THREE.MathUtils.degToRad(thetaServo);
		nodes.testerPcb.position.set(0, 0, MACHINE.POS.TESTER_Z_REL - ex * 12);

		// 3. Horizontal lead screw + Y slider base (07a)
		nodes.hScrewPivot.position.set(
			MACHINE.POS.H_SCREW[0],
			MACHINE.POS.H_SCREW[1] - ex * 12,
			MACHINE.POS.H_SCREW[2]
		);
		nodes.hScrewPivot.rotation.y = (2 * Math.PI * yBed) / MACHINE.LEAD_PITCH_MM;
		nodes.hBaseGroup.position.set(MACHINE.POS.BED_X, yBed - 35.0, MACHINE.POS.BED_Z);

		// 4. Magnetic lift-off plate (07b) + DUT PCB + 4x dynamic clamps
		nodes.hPlateGroup.position.set(
			MACHINE.POS.BED_X,
			yBed + plateSlideY,
			MACHINE.POS.PLATE_Z + zLift + ex * 28
		);

		const clampX = pcbW / 2.0 - MACHINE.CLAMP_SHOULDER_MM;
		const clampY = Math.min(pcbH * 0.25, 13.5);
		const plateZTop = MACHINE.PLATE_THICKNESS_MM;

		nodes.clamp1.position.set(clampX + ex * 16, -clampY, plateZTop + ex * 14);
		nodes.clamp2.position.set(clampX + ex * 16, clampY, plateZTop + ex * 14);
		nodes.clamp3.position.set(-clampX - ex * 16, -clampY, plateZTop + ex * 14);
		nodes.clamp4.position.set(-clampX - ex * 16, clampY, plateZTop + ex * 14);

		// M3 screw indicators ride cleanly on the +/-30.5mm side Y tracks
		nodes.clampScrew1.position.set(30.5 + ex * 16, -clampY, plateZTop + 3.6 + ex * 22);
		nodes.clampScrew2.position.set(30.5 + ex * 16, clampY, plateZTop + 3.6 + ex * 22);
		nodes.clampScrew3.position.set(-30.5 - ex * 16, -clampY, plateZTop + 3.6 + ex * 22);
		nodes.clampScrew4.position.set(-30.5 - ex * 16, clampY, plateZTop + 3.6 + ex * 22);

		// DUT PCB sizing (real REF_DUT_PCB for 45x50, clean parametric board for custom square/rect shapes)
		if (dynamicDutGroup) {
			dynamicDutGroup.position.set(0, 0, plateZTop + ex * 6);
			const isStandard45x50 = Math.abs(pcbW - 45) < 0.05 && Math.abs(pcbH - 50) < 0.05;
			if (refDutMesh) refDutMesh.visible = isStandard45x50;
			if (customDutMesh) {
				customDutMesh.visible = !isStandard45x50;
				customDutMesh.scale.set(pcbW / 45.0, pcbH / 50.0, 1.0);
			}
		}

		// Hardware visibility & X-Ray
		for (const hw of [
			nodes.vMotor,
			nodes.hMotor,
			nodes.brgV,
			nodes.brgH,
			nodes.servo,
			nodes.testerPcb,
			nodes.dutHolder
		]) {
			if (hw) hw.visible = showHardware;
		}
		for (const m of transparentToggleMats) {
			m.transparent = xray;
			m.opacity = xray ? 0.36 : 1.0;
			m.depthWrite = !xray;
			m.needsUpdate = true;
		}
		if (plateMat) {
			plateMat.transparent = acrylicPlate || xray;
			plateMat.opacity = xray ? 0.32 : acrylicPlate ? 0.72 : 1.0;
			plateMat.color.set(acrylicPlate ? '#38bdf8' : '#cbd5e1');
			plateMat.metalness = acrylicPlate ? 0.08 : 0.55;
			plateMat.roughness = acrylicPlate ? 0.22 : 0.35;
			plateMat.needsUpdate = true;
		}
		if (contactPadMesh) {
			contactPadMesh.material.emissiveIntensity = contactActive && zLift < 0.15 ? 1.8 : 0.08;
			contactPadMesh.material.opacity = contactActive && zLift < 0.15 ? 0.85 : 0.22;
		}
	}

	onMount(async () => {
		scene = new THREE.Scene();
		scene.background = new THREE.Color('#090d16');
		scene.fog = new THREE.FogExp2('#090d16', 0.00085);

		const w = container.clientWidth || 960;
		const h = container.clientHeight || 640;
		camera = new THREE.PerspectiveCamera(38, w / h, 1, 2000);
		camera.position.set(230, 190, 220);

		renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
		renderer.setSize(w, h);
		renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.12;
		container.appendChild(renderer.domElement);

		controls = new OrbitControls(camera, renderer.domElement);
		controls.enableDamping = true;
		controls.dampingFactor = 0.07;
		controls.target.set(48, 52, 0);
		controls.minDistance = 75;
		controls.maxDistance = 650;
		controls.maxPolarAngle = Math.PI * 0.495;
		controls.addEventListener('start', () => {
			camTransition = null;
		});

		// Studio lighting + workbench floor
		const hemi = new THREE.HemisphereLight('#dbeafe', '#1e293b', 0.95);
		scene.add(hemi);

		const keyLight = new THREE.DirectionalLight('#ffffff', 2.0);
		keyLight.position.set(220, 320, 180);
		keyLight.castShadow = true;
		keyLight.shadow.mapSize.set(2048, 2048);
		keyLight.shadow.camera.left = -160;
		keyLight.shadow.camera.right = 160;
		keyLight.shadow.camera.top = 160;
		keyLight.shadow.camera.bottom = -160;
		keyLight.shadow.camera.near = 20;
		keyLight.shadow.camera.far = 700;
		keyLight.shadow.bias = -0.0005;
		scene.add(keyLight);

		const rimLight = new THREE.DirectionalLight('#38bdf8', 0.75);
		rimLight.position.set(-200, 140, -180);
		scene.add(rimLight);

		const grid = new THREE.GridHelper(360, 36, '#334155', '#1e293b');
		grid.position.set(40, -0.2, 0);
		scene.add(grid);

		const floor = new THREE.Mesh(
			new THREE.PlaneGeometry(600, 600),
			makeMat({ color: '#0b1120', roughness: 0.92, metalness: 0.05 })
		);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(40, -0.35, 0);
		floor.receiveShadow = true;
		scene.add(floor);

		// Machine root rotated -90 deg around X so internal children use exact SolidWorks (X, Y, Z_up) mm!
		const machineGroup = new THREE.Group();
		machineGroup.rotation.x = -Math.PI / 2;
		scene.add(machineGroup);

		try {
			const loader = new STLLoader();
			const files = [
				'01_Base_Motor_Column_Frame.STL',
				'02_Quad_Helical_Lead_Screw.STL',
				'03_Tester_Carriage_Arm.STL',
				'04_Top_Bearing_Cap.STL',
				'05_Rotating_PCB_Holder.STL',
				'06_Horizontal_Lead_Screw.STL',
				'07a_Magnetic_Slider_Base.STL',
				'07b_Removable_PCB_Plate.STL',
				'08_Horizontal_End_Cap.STL',
				'09_Universal_PCB_Clamp.STL',
				'REF_28BYJ48_Motor.STL',
				'REF_685ZZ_Bearing.STL',
				'REF_MG90S_Servo.STL',
				'REF_PCB_Tester_45x50.STL',
				'REF_DUT_PCB.STL'
			];
			const geos = await Promise.all(files.map((f) => loadSTL(loader, `${base}/models/${f}`)));
			const [
				gBase,
				gScrewV,
				gCarr,
				gCapV,
				gHolder,
				gScrewH,
				gBaseH,
				gPlateH,
				gCapH,
				gClamp,
				gMotor,
				gBrg,
				gServo,
				gTester,
				gDut
			] = geos;

			// Materials
			const matFrame = makeMat({ color: '#3b485e', roughness: 0.56, metalness: 0.1 });
			const matScrew = makeMat({ color: '#94a3b8', roughness: 0.34, metalness: 0.3 });
			const matAccent = makeMat({ color: '#2563eb', roughness: 0.45, metalness: 0.08 });
			const matAmber = makeMat({ color: '#f59e0b', roughness: 0.42, metalness: 0.06 });
			const matMotor = makeMat({ color: '#cbd5e1', roughness: 0.3, metalness: 0.78 });
			const matBrg = makeMat({ color: '#e2e8f0', roughness: 0.18, metalness: 0.92 });
			const matServo = makeMat({ color: '#1d4ed8', roughness: 0.42, metalness: 0.12 });
			const matPcbDark = makeMat({ color: '#111827', roughness: 0.5, metalness: 0.25 });
			const matPcbGreen = makeMat({ color: '#15803d', roughness: 0.48, metalness: 0.15 });
			const matMagnet = makeMat({ color: '#f8fafc', roughness: 0.15, metalness: 0.96 });
			const matM3Screw = makeMat({ color: '#334155', roughness: 0.3, metalness: 0.85 });

			plateMat = makeMat({
				color: '#38bdf8',
				roughness: 0.22,
				metalness: 0.08,
				transparent: true,
				opacity: 0.72
			});
			transparentToggleMats.push(matFrame, matAccent);

			const mkMesh = (geo, mat) => {
				const m = new THREE.Mesh(geo, mat);
				m.castShadow = true;
				m.receiveShadow = true;
				return m;
			};

			// Fixed Frame + Caps + Reference Motors/Bearings
			machineGroup.add(mkMesh(gBase, matFrame));

			nodes.cap = mkMesh(gCapV, matFrame);
			machineGroup.add(nodes.cap);

			nodes.hCap = mkMesh(gCapH, matFrame);
			machineGroup.add(nodes.hCap);

			nodes.vMotor = mkMesh(gMotor, matMotor);
			machineGroup.add(nodes.vMotor);

			nodes.hMotor = mkMesh(gMotor, matMotor);
			nodes.hMotor.rotation.copy(swEuler(-90, -90, 0));
			machineGroup.add(nodes.hMotor);

			nodes.brgV = mkMesh(gBrg, matBrg);
			machineGroup.add(nodes.brgV);

			nodes.brgH = mkMesh(gBrg, matBrg);
			nodes.brgH.rotation.copy(swEuler(-90, 0, 0));
			machineGroup.add(nodes.brgH);

			// Vertical Lead Screw Pivot
			nodes.vScrewPivot = new THREE.Group();
			nodes.vScrewPivot.add(mkMesh(gScrewV, matScrew));
			machineGroup.add(nodes.vScrewPivot);

			// Carriage + Servo + Rotary Tester Head
			nodes.carriageGroup = new THREE.Group();
			nodes.carriageGroup.add(mkMesh(gCarr, matAccent));
			machineGroup.add(nodes.carriageGroup);

			nodes.servo = mkMesh(gServo, matServo);
			nodes.carriageGroup.add(nodes.servo);

			nodes.servoHeadPivot = new THREE.Group();
			nodes.servoHeadPivot.add(mkMesh(gHolder, matAmber));

			// Upper tester PCB + multi-material 8x8 male header (shroud + 64 chrome pins pointing down)
			nodes.testerPcb = new THREE.Group();
			nodes.testerPcb.add(mkMesh(gTester, matPcbDark));
			const upperShroud = mkMesh(
				new THREE.BoxGeometry(20.36, 20.36, 2.52),
				makeMat({ color: '#0f172a', roughness: 0.55, metalness: 0.08 })
			);
			upperShroud.position.z = -1.26;
			nodes.testerPcb.add(upperShroud);

			const upperPins = new THREE.InstancedMesh(
				new THREE.BoxGeometry(0.66, 0.66, 6.52),
				matBrg,
				64
			);
			upperPins.castShadow = true;
			const dummy = new THREE.Object3D();
			let pIdx = 0;
			for (let ix = 0; ix < 8; ix++) {
				for (let iy = 0; iy < 8; iy++) {
					dummy.position.set((ix - 3.5) * 2.54, (iy - 3.5) * 2.54, -2.5 - 3.26);
					dummy.updateMatrix();
					upperPins.setMatrixAt(pIdx++, dummy.matrix);
				}
			}
			upperPins.instanceMatrix.needsUpdate = true;
			nodes.testerPcb.add(upperPins);

			nodes.servoHeadPivot.add(nodes.testerPcb);
			nodes.carriageGroup.add(nodes.servoHeadPivot);

			// Horizontal Lead Screw Pivot
			nodes.hScrewPivot = new THREE.Group();
			const hScrewMesh = mkMesh(gScrewH, matScrew);
			hScrewMesh.rotation.copy(swEuler(-90, -90, 0));
			nodes.hScrewPivot.add(hScrewMesh);
			machineGroup.add(nodes.hScrewPivot);

			// 07a Magnetic Slider Base + 2x embedded N35 Ø3.0x1.5mm magnets
			nodes.hBaseGroup = new THREE.Group();
			const hBaseMesh = mkMesh(gBaseH, matAccent);
			hBaseMesh.rotation.copy(swEuler(-90, 0, 0));
			nodes.hBaseGroup.add(hBaseMesh);

			const magGeo = new THREE.CylinderGeometry(1.5, 1.5, 1.5, 24);
			for (const [mx, my] of MACHINE.MAGNET_XY) {
				// On hBaseGroup (origin X=80, Y=yBed-35, Z=17): top surface is at Y_rel = +35+my, Z_rel = +12.0
				const mag = mkMesh(magGeo, matMagnet);
				mag.rotation.x = Math.PI / 2;
				mag.position.set(mx, 35.0 + my, 12.0 - 0.75);
				nodes.hBaseGroup.add(mag);
			}
			machineGroup.add(nodes.hBaseGroup);

			// 07b Laser-Cut 3mm Removable PCB Plate + 2x embedded N35 magnets + dynamic DUT PCB + 4x Clamps
			nodes.hPlateGroup = new THREE.Group();
			nodes.hPlateMesh = mkMesh(gPlateH, plateMat);
			nodes.hPlateGroup.add(nodes.hPlateMesh);

			for (const [mx, my] of MACHINE.MAGNET_XY) {
				const magTop = mkMesh(magGeo, matMagnet);
				magTop.rotation.x = Math.PI / 2;
				magTop.position.set(mx, my, 0.75);
				nodes.hPlateGroup.add(magTop);
			}

			// DUT PCB Holder Group
			dynamicDutGroup = new THREE.Group();
			nodes.dutHolder = dynamicDutGroup;
			refDutMesh = mkMesh(gDut, matPcbGreen);
			dynamicDutGroup.add(refDutMesh);

			const customBoardGeo = new THREE.BoxGeometry(45, 50, MACHINE.DUT_THICKNESS_MM);
			customDutMesh = new THREE.Mesh(customBoardGeo, matPcbGreen);
			customDutMesh.position.z = MACHINE.DUT_THICKNESS_MM / 2;
			customDutMesh.castShadow = true;
			customDutMesh.receiveShadow = true;
			customDutMesh.visible = false;
			dynamicDutGroup.add(customDutMesh);

			// Clean downside PCB top test-target indicator zone (no male header on bottom PCB)
			const padMat = new THREE.MeshStandardMaterial({
				color: '#22d3ee',
				emissive: '#06b6d4',
				emissiveIntensity: 0.1,
				transparent: true,
				opacity: 0.2,
				roughness: 0.3
			});
			allMaterials.push(padMat);
			contactPadMesh = new THREE.Mesh(new THREE.PlaneGeometry(20.5, 20.5), padMat);
			contactPadMesh.position.z = MACHINE.DUT_THICKNESS_MM + 0.06;
			dynamicDutGroup.add(contactPadMesh);

			nodes.hPlateGroup.add(dynamicDutGroup);

			// 4x Universal PCB Clamps + 4x M3 fasteners
			const screwGeo = new THREE.CylinderGeometry(2.7, 2.7, 2.6, 16);
			for (let i = 1; i <= 4; i++) {
				const c = mkMesh(gClamp, matAmber);
				if (i >= 3) c.rotation.z = Math.PI;
				nodes[`clamp${i}`] = c;
				nodes.hPlateGroup.add(c);

				const scr = mkMesh(screwGeo, matM3Screw);
				scr.rotation.x = Math.PI / 2;
				nodes[`clampScrew${i}`] = scr;
				nodes.hPlateGroup.add(scr);
			}

			machineGroup.add(nodes.hPlateGroup);
			updateTransforms();
		} catch (e) {
			loadError = `Failed to load 3D CAD models: ${e?.message || e}`;
		}

		resizeObs = new ResizeObserver(() => {
			if (!container || !renderer || !camera) return;
			const cw = container.clientWidth;
			const ch = container.clientHeight;
			if (cw > 0 && ch > 0) {
				camera.aspect = cw / ch;
				camera.updateProjectionMatrix();
				renderer.setSize(cw, ch);
			}
		});
		resizeObs.observe(container);

		const animate = () => {
			rafId = requestAnimationFrame(animate);
			if (camTransition) {
				camTransition.t = Math.min(1, camTransition.t + 0.08);
				const ease = 1 - Math.pow(1 - camTransition.t, 3);
				camera.position.lerpVectors(camTransition.startPos, camTransition.endPos, ease);
				controls.target.lerpVectors(camTransition.startTarget, camTransition.endTarget, ease);
				if (camTransition.t >= 1) camTransition = null;
			}
			controls.update();
			renderer.render(scene, camera);
		};
		animate();
	});

	$effect(() => {
		// Re-run whenever kinematic or visual props update
		zCarr;
		yBed;
		thetaServo;
		zLift;
		plateSlideY;
		pcbW;
		pcbH;
		showHardware;
		xray;
		acrylicPlate;
		explode;
		contactActive;
		updateTransforms();
	});

	onDestroy(() => {
		if (rafId) cancelAnimationFrame(rafId);
		if (resizeObs) resizeObs.disconnect();
		if (controls) controls.dispose();
		for (const m of allMaterials) m.dispose();
		if (scene) {
			scene.traverse((obj) => {
				if (obj.geometry) obj.geometry.dispose();
			});
		}
		if (renderer) {
			renderer.dispose();
			renderer.domElement?.remove();
		}
	});
</script>

<div class="relative h-full w-full overflow-hidden bg-slate-950 select-none">
	<div bind:this={container} class="h-full w-full cursor-grab active:cursor-grabbing"></div>

	{#if loadError}
		<div class="absolute inset-0 flex items-center justify-center bg-slate-950/90 p-6">
			<div
				class="max-w-md rounded-xl border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-200"
			>
				{loadError}
			</div>
		</div>
	{:else if loadedCount < totalModels}
		<div
			class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/90 backdrop-blur-sm"
		>
			<div class="h-2 w-56 overflow-hidden rounded-full bg-slate-800">
				<div
					class="h-full bg-sky-400 transition-all duration-150"
					style={`width: ${(loadedCount / totalModels) * 100}%`}
				></div>
			</div>
			<p class="font-mono text-xs tracking-wide text-slate-300">
				Loading SolidWorks CAD assembly ({loadedCount}/{totalModels} parts)...
			</p>
		</div>
	{/if}
</div>
