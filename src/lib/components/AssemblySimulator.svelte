<script>
	import { onMount, onDestroy } from 'svelte';
	import { asset } from '$app/paths';
	import * as THREE from 'three';
	import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
	import { STLLoader } from 'three/addons/loaders/STLLoader.js';
	import { MACHINE } from '#lib/data/machineSpec.js';

	/**
	 * @type {{
	 *   zCarr?: number,
	 *   yBed?: number,
	 *   thetaServo?: number,
	 *   zLift?: number,
	 *   plateSlideY?: number,
	 *   pcbW?: number,
	 *   pcbH?: number,
	 *   showHardware?: boolean,
	 *   xray?: boolean,
	 *   acrylicPlate?: boolean,
	 *   explode?: number,
	 *   contactActive?: boolean,
	 *   targetZCarr?: number,
	 *   targetYBed?: number,
	 *   targetThetaServo?: number,
	 *   targetZLift?: number,
	 *   showTargetGhost?: boolean
	 * }}
	 */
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
		contactActive = false,
		targetZCarr = 52.0,
		targetYBed = 0.0,
		targetThetaServo = 0,
		targetZLift = 0.0,
		showTargetGhost = false
	} = $props();

	/** @type {HTMLDivElement | null} */
	let container = $state(null);
	let loadedCount = $state(0);
	const totalModels = 15;
	let loadError = $state('');

	/** @type {THREE.Scene | undefined} */
	let scene;
	/** @type {THREE.PerspectiveCamera | undefined} */
	let camera;
	/** @type {THREE.WebGLRenderer | undefined} */
	let renderer;
	/** @type {OrbitControls | undefined} */
	let controls;
	let rafId = 0;
	/** @type {ResizeObserver | undefined} */
	let resizeObs;
	/** @type {{ startPos: THREE.Vector3, startTarget: THREE.Vector3, endPos: THREE.Vector3, endTarget: THREE.Vector3, t: number } | null} */
	let camTransition = null;

	/** @type {Record<string, THREE.Object3D>} */
	const nodes = {};
	/** @type {THREE.MeshStandardMaterial[]} */
	const allMaterials = [];
	/** @type {THREE.MeshStandardMaterial[]} */
	const transparentToggleMats = [];
	/** @type {THREE.MeshStandardMaterial | null} */
	let plateMat = null;
	/** @type {THREE.Group | null} */
	let dynamicDutGroup = null;
	/** @type {THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null} */
	let contactPadMesh = null;
	/** @type {THREE.Mesh | null} */
	let refDutMesh = null;
	/** @type {THREE.Mesh | null} */
	let customDutMesh = null;

	/**
	 * @param {number} rxDeg
	 * @param {number} ryDeg
	 * @param {number} rzDeg
	 */
	function swEuler(rxDeg, ryDeg, rzDeg) {
		return new THREE.Euler(
			THREE.MathUtils.degToRad(rxDeg),
			THREE.MathUtils.degToRad(ryDeg),
			THREE.MathUtils.degToRad(rzDeg),
			'ZYX'
		);
	}

	/**
	 * @param {THREE.MeshStandardMaterialParameters} opts
	 */
	function makeMat(opts) {
		const mat = new THREE.MeshStandardMaterial({
			roughness: 0.48,
			metalness: 0.1,
			...opts
		});
		allMaterials.push(mat);
		return mat;
	}

	/** @type {Map<string, THREE.BufferGeometry>} */
	const stlGeometryCache = new Map();

	/**
	 * Load & parse STL with in-memory + Browser Cache API caching for instant reloads.
	 * @param {STLLoader} loader
	 * @param {string} url
	 * @returns {Promise<THREE.BufferGeometry>}
	 */
	async function loadSTL(loader, url) {
		const cachedGeo = stlGeometryCache.get(url);
		if (cachedGeo) {
			loadedCount += 1;
			return cachedGeo.clone();
		}

		let buf = null;
		if (typeof caches !== 'undefined') {
			try {
				const cache = await caches.open('gridtest-stl-v1');
				let res = await cache.match(url);
				if (!res) {
					res = await fetch(url);
					if (res.ok) await cache.put(url, res.clone());
				}
				if (res.ok) buf = await res.arrayBuffer();
			} catch {
				// fallback to direct fetch
			}
		}
		if (!buf) {
			const res = await fetch(url);
			if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
			buf = await res.arrayBuffer();
		}

		const geo = loader.parse(buf);
		geo.computeVertexNormals();
		stlGeometryCache.set(url, geo);
		loadedCount += 1;
		return geo.clone();
	}

	/** @param {'iso' | 'bed' | 'front' | 'side' | 'top'} viewName */
	export function setView(viewName) {
		if (!camera || !controls) return;
		/** @type {Record<string, { pos: [number, number, number], target: [number, number, number] }>} */
		const presets = {
			iso: { pos: [230, 190, 220], target: [48, 52, 0] },
			bed: { pos: [148, 92, 118], target: [80, 32, -yBed] },
			front: { pos: [50, 62, 265], target: [50, 62, 0] },
			side: { pos: [290, 62, 0], target: [50, 62, 0] },
			top: { pos: [50, 285, 0.1], target: [50, 40, 0] }
		};
		const p = presets[viewName] ?? presets.iso;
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

		// DUT PCB sizing (real REF_DUT_PCB for 45x50, parametric board for custom shapes)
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
			m.opacity = xray ? 0.34 : 1.0;
			m.depthWrite = !xray;
			m.needsUpdate = true;
		}
		if (plateMat) {
			plateMat.transparent = acrylicPlate || xray;
			plateMat.opacity = xray ? 0.3 : acrylicPlate ? 0.62 : 1.0;
			plateMat.color.set(acrylicPlate ? '#86EFAC' : '#D1D5DB');
			plateMat.metalness = acrylicPlate ? 0.08 : 0.45;
			plateMat.roughness = acrylicPlate ? 0.2 : 0.38;
			plateMat.needsUpdate = true;
		}
		if (contactPadMesh) {
			const isEngaged = contactActive && zLift < 0.15;
			contactPadMesh.material.color.set(isEngaged ? '#16A34A' : '#0F1411');
			contactPadMesh.material.emissive.set(isEngaged ? '#16A34A' : '#0F1411');
			contactPadMesh.material.emissiveIntensity = isEngaged ? 0.9 : 0.05;
			contactPadMesh.material.opacity = isEngaged ? 0.72 : 0.16;
		}

		// Target ghost outline preview while dragging sliders
		if (nodes.ghostCarriageGroup && nodes.ghostStageGroup) {
			nodes.ghostCarriageGroup.visible = showTargetGhost;
			nodes.ghostStageGroup.visible = showTargetGhost;
			if (showTargetGhost) {
				nodes.ghostCarriageGroup.position.set(-ex * 18, 0, targetZCarr);
				nodes.ghostServoPivot.position.set(80, 0, MACHINE.POS.HOLDER_Z_REL - ex * 8);
				nodes.ghostServoPivot.rotation.z = THREE.MathUtils.degToRad(targetThetaServo);
				nodes.ghostBaseMesh.position.set(MACHINE.POS.BED_X, targetYBed - 35.0, MACHINE.POS.BED_Z);
				nodes.ghostPlateMesh.position.set(
					MACHINE.POS.BED_X,
					targetYBed + plateSlideY,
					MACHINE.POS.PLATE_Z + targetZLift + ex * 28
				);
			}
		}
	}

	onMount(async () => {
		if (!container) return;

		scene = new THREE.Scene();
		scene.background = new THREE.Color('#F3F6F4');
		scene.fog = new THREE.Fog('#F3F6F4', 420, 900);

		const w = container.clientWidth || 960;
		const h = container.clientHeight || 640;
		camera = new THREE.PerspectiveCamera(38, w / h, 1, 2000);
		camera.position.set(230, 190, 220);

		renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
		renderer.setSize(w, h);
		renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFShadowMap;
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.05;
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

		// Bright CAD light-studio lighting + workbench grid
		const hemi = new THREE.HemisphereLight('#FFFFFF', '#D1D5DB', 1.15);
		scene.add(hemi);

		const keyLight = new THREE.DirectionalLight('#FFFFFF', 1.85);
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

		const rimLight = new THREE.DirectionalLight('#86EFAC', 0.45);
		rimLight.position.set(-200, 140, -180);
		scene.add(rimLight);

		const grid = new THREE.GridHelper(360, 36, '#94A3B8', '#CBD5E1');
		grid.position.set(40, -0.2, 0);
		scene.add(grid);

		const floor = new THREE.Mesh(
			new THREE.PlaneGeometry(600, 600),
			makeMat({ color: '#EDF2EF', roughness: 0.94, metalness: 0.02 })
		);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(40, -0.35, 0);
		floor.receiveShadow = true;
		scene.add(floor);

		// Machine root rotated -90 deg around X so internal children use exact SolidWorks (X, Y, Z_up) mm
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
			const geos = await Promise.all(files.map((f) => loadSTL(loader, asset(`models/${f}`))));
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

			// Materials aligned with GridTest palette (Black, White, Green, Signal Red, brushed steel)
			const matFrame = makeMat({ color: '#1F2923', roughness: 0.52, metalness: 0.12 });
			const matScrew = makeMat({ color: '#94A3B8', roughness: 0.34, metalness: 0.35 });
			const matAccent = makeMat({ color: '#16A34A', roughness: 0.44, metalness: 0.08 });
			const matClamp = makeMat({ color: '#DC2626', roughness: 0.42, metalness: 0.08 });
			const matMotor = makeMat({ color: '#CBD5E1', roughness: 0.28, metalness: 0.78 });
			const matBrg = makeMat({ color: '#E2E8F0', roughness: 0.18, metalness: 0.92 });
			const matServo = makeMat({ color: '#0F1411', roughness: 0.45, metalness: 0.14 });
			const matPcbDark = makeMat({ color: '#0F1411', roughness: 0.48, metalness: 0.22 });
			const matPcbGreen = makeMat({ color: '#15803D', roughness: 0.46, metalness: 0.15 });
			const matMagnet = makeMat({ color: '#F8FAFC', roughness: 0.15, metalness: 0.96 });
			const matM3Screw = makeMat({ color: '#334155', roughness: 0.3, metalness: 0.85 });

			plateMat = makeMat({
				color: '#86EFAC',
				roughness: 0.2,
				metalness: 0.08,
				transparent: true,
				opacity: 0.62
			});
			transparentToggleMats.push(matFrame, matAccent);

			/**
			 * @param {THREE.BufferGeometry} geo
			 * @param {THREE.Material} mat
			 */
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
			nodes.servoHeadPivot.add(mkMesh(gHolder, matClamp));

			// Upper tester PCB + multi-material 8x8 male header (shroud + 64 pins pointing down)
			nodes.testerPcb = new THREE.Group();
			nodes.testerPcb.add(mkMesh(gTester, matPcbDark));
			const upperShroud = mkMesh(
				new THREE.BoxGeometry(20.36, 20.36, 2.52),
				makeMat({ color: '#0F1411', roughness: 0.55, metalness: 0.08 })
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

			// Clean downside PCB top test-target indicator zone
			const padMat = makeMat({
				color: '#16A34A',
				emissive: '#16A34A',
				emissiveIntensity: 0.08,
				transparent: true,
				opacity: 0.18,
				roughness: 0.3
			});
			contactPadMesh = new THREE.Mesh(new THREE.PlaneGeometry(20.5, 20.5), padMat);
			contactPadMesh.position.z = MACHINE.DUT_THICKNESS_MM + 0.06;
			dynamicDutGroup.add(contactPadMesh);

			nodes.hPlateGroup.add(dynamicDutGroup);

			// 4x Universal PCB Clamps + 4x M3 fasteners
			const screwGeo = new THREE.CylinderGeometry(2.7, 2.7, 2.6, 16);
			for (let i = 1; i <= 4; i++) {
				const c = mkMesh(gClamp, matClamp);
				if (i >= 3) c.rotation.z = Math.PI;
				nodes[`clamp${i}`] = c;
				nodes.hPlateGroup.add(c);

				const scr = mkMesh(screwGeo, matM3Screw);
				scr.rotation.x = Math.PI / 2;
				nodes[`clampScrew${i}`] = scr;
				nodes.hPlateGroup.add(scr);
			}

			machineGroup.add(nodes.hPlateGroup);

			// Wireframe outline ghost meshes for slider drag preview
			const matGhost = makeMat({
				color: '#16A34A',
				emissive: '#16A34A',
				emissiveIntensity: 0.35,
				wireframe: true,
				transparent: true,
				opacity: 0.48,
				depthWrite: false
			});
			const mkGhost = (/** @type {THREE.BufferGeometry} */ geo) => new THREE.Mesh(geo, matGhost);

			nodes.ghostCarriageGroup = new THREE.Group();
			nodes.ghostCarriageGroup.add(mkGhost(gCarr));
			nodes.ghostServoPivot = new THREE.Group();
			nodes.ghostServoPivot.add(mkGhost(gHolder));
			const gTesterGhost = mkGhost(gTester);
			gTesterGhost.position.set(0, 0, MACHINE.POS.TESTER_Z_REL);
			nodes.ghostServoPivot.add(gTesterGhost);
			nodes.ghostCarriageGroup.add(nodes.ghostServoPivot);
			nodes.ghostCarriageGroup.visible = false;
			machineGroup.add(nodes.ghostCarriageGroup);

			nodes.ghostStageGroup = new THREE.Group();
			nodes.ghostBaseMesh = mkGhost(gBaseH);
			nodes.ghostBaseMesh.rotation.copy(swEuler(-90, 0, 0));
			nodes.ghostStageGroup.add(nodes.ghostBaseMesh);
			nodes.ghostPlateMesh = mkGhost(gPlateH);
			nodes.ghostStageGroup.add(nodes.ghostPlateMesh);
			nodes.ghostStageGroup.visible = false;
			machineGroup.add(nodes.ghostStageGroup);

			updateTransforms();
		} catch (e) {
			loadError = `Failed to load 3D CAD models: ${e instanceof Error ? e.message : String(e)}`;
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
			if (camTransition && camera && controls) {
				camTransition.t = Math.min(1, camTransition.t + 0.08);
				const ease = 1 - Math.pow(1 - camTransition.t, 3);
				camera.position.lerpVectors(camTransition.startPos, camTransition.endPos, ease);
				controls.target.lerpVectors(camTransition.startTarget, camTransition.endTarget, ease);
				if (camTransition.t >= 1) camTransition = null;
			}
			controls?.update();
			if (scene && camera) renderer?.render(scene, camera);
		};
		animate();
	});

	$effect(() => {
		void zCarr;
		void yBed;
		void thetaServo;
		void zLift;
		void plateSlideY;
		void pcbW;
		void pcbH;
		void showHardware;
		void xray;
		void acrylicPlate;
		void explode;
		void contactActive;
		void targetZCarr;
		void targetYBed;
		void targetThetaServo;
		void targetZLift;
		void showTargetGhost;
		updateTransforms();
	});

	onDestroy(() => {
		if (rafId) cancelAnimationFrame(rafId);
		if (resizeObs) resizeObs.disconnect();
		if (controls) controls.dispose();
		for (const m of allMaterials) m.dispose();
		if (scene) {
			scene.traverse((obj) => {
				if (obj instanceof THREE.Mesh && obj.geometry) {
					obj.geometry.dispose();
				}
			});
		}
		if (renderer) {
			renderer.dispose();
			renderer.domElement?.remove();
		}
	});
</script>

<div class="relative h-full w-full overflow-hidden bg-[#F3F6F4] select-none">
	<div bind:this={container} class="h-full w-full cursor-grab active:cursor-grabbing"></div>

	{#if loadError}
		<div class="absolute inset-0 flex items-center justify-center bg-[#F8FAF9]/95 p-6">
			<div class="max-w-md rounded-xl border border-[#DC2626] bg-[#FEE2E2] p-4 text-sm font-medium text-[#B91C1C]">
				{loadError}
			</div>
		</div>
	{:else if loadedCount < totalModels}
		<div class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#F8FAF9]/90 backdrop-blur-sm">
			<div class="h-2.5 w-60 overflow-hidden rounded-full border border-black/20 bg-white">
				<div
					class="h-full bg-[#16A34A] transition-all duration-150"
					style={`width: ${(loadedCount / totalModels) * 100}%`}
				></div>
			</div>
			<p class="font-mono text-xs font-semibold tracking-wide text-black">
				Loading SolidWorks CAD assembly ({loadedCount}/{totalModels} STL parts)...
			</p>
		</div>
	{/if}
</div>
