<script>
	import { onMount } from 'svelte';
	import {
		ArrowLeft,
		Check,
		RotateCw,
		RotateCcw,
		Hand,
		MapPin,
		Upload,
		Play,
		Download,
		X,
		ZoomIn,
		ZoomOut,
		FileCode2,
		Box
	} from '@lucide/svelte';
	import {
		parseGerberFileOrZip,
		extractGerberTestConnections,
		tracePadConnectivity
	} from '#lib/utils/gerberParser.js';
	import { loadGerberHistory } from '#lib/utils/gerberCache.js';

	const PITCH = 2.54;
	const NEEDLE_RADIUS = 0.45;
	const SLIDE_LIMIT_MM = 18.0;
	const PCB_HALF_W = 7.6;
	const PCB_PAD_BOUND = 7.0;

	/**
	 * @typedef {Object} Needle
	 * @property {number} id
	 * @property {string} label
	 * @property {string} rc
	 * @property {number} row
	 * @property {number} col
	 * @property {number} x
	 * @property {number} y
	 */

	/**
	 * @typedef {Object} AlignSolution
	 * @property {Needle} nA
	 * @property {Needle} nB
	 * @property {number} thetaDeg
	 * @property {number} slideMm
	 * @property {number} err1
	 * @property {number} err2
	 * @property {number} maxErr
	 * @property {number} totalErr
	 * @property {boolean} reachable
	 * @property {boolean} locked
	 * @property {string} status
	 */

	let needleGridSize = $state(4);
	let cadZoom = $state(1);
	let cadPanX = $state(0);
	let cadPanY = $state(0);
	let isPanningCanvas = $state(false);
	let panStartX = 0;
	let panStartY = 0;

	/** @type {Record<'full360' | 'limit180Center' | 'limit180Pos', { min: number, max: number, label: string }>} */
	const ROTATION_LIMITS = {
		full360: { min: -180, max: 180, label: 'Full 360° (-180°..+180°)' },
		limit180Center: { min: -90, max: 90, label: '180° Servo (-90°..+90°)' },
		limit180Pos: { min: 0, max: 180, label: '180° Servo (0°..+180°)' }
	};

	/** @type {'rotatedRail' | 'fixedRail'} */
	let mode = $state('rotatedRail');
	/** @type {'full360' | 'limit180Center' | 'limit180Pos'} */
	let rotLimit = $state('limit180Center');
	let thetaDeg = $state(0.0);
	let slideMm = $state(0.0);
	let pad1 = $state({ x: 0, y: 0 });
	let pad2 = $state({ x: 0, y: 0 });
	let selectedPadAId = $state('');
	let selectedPadBId = $state('');
	let hasPads = $derived(loadedGerber !== null && loadedGerber.pads.length > 0);
	let visibleGerberPads = $derived(
		loadedGerber
			? loadedGerber.pads.filter((p) => (p.side ?? 'top') === gerberLayerView)
			: []
	);
	let padRadius = $state(0.65);
	/** @type {'drag' | 'place1' | 'place2'} */
	let tool = $state('drag');
	let snapMm = $state(0);
	/** @type {1 | 2 | null} */
	let draggingPad = $state(null);
	let animating = $state(false);
	let animStepBanner = $state('');
	let hardStopMsg = $state('Range: [-90°, +90°]');
	let hardStopActive = $state(false);

	// 2-Pass Sequential Probe log state
	let twoPassVisible = $state(false);
	let twoPassStatus = $state('RUNNING');
	let twoPassDone = $state(false);
	let twoPassPass1Log = $state('Pass 1 (PAD 1): Pending...');
	let twoPassPass2Log = $state('Pass 2 (PAD 2): Pending...');

	/**
	 * @typedef {Object} GerberReportRow
	 * @property {string} id
	 * @property {string} net
	 * @property {string} padAId
	 * @property {string} padBId
	 * @property {string} needles
	 * @property {number} thetaDeg
	 * @property {number} slideMm
	 * @property {number} maxErr
	 * @property {'WORKED' | 'NOT_CAUGHT'} status
	 * @property {string} reason
	 */

	/** @type {import('#lib/utils/gerberCache.js').GerberHistoryEntry[]} */
	let cachedGerbers = $state([]);
	/** @type {{ name: string, widthMm: number, heightMm: number, pads: import('#lib/utils/gerberParser.js').GerberPad[], traces: import('#lib/utils/gerberParser.js').GerberTrace[], outlineTraces: import('#lib/utils/gerberParser.js').GerberTrace[], polygons: import('#lib/utils/gerberParser.js').GerberPolygon[], connections: { id: string, net: string, padA: import('#lib/utils/gerberParser.js').GerberPad, padB: import('#lib/utils/gerberParser.js').GerberPad, segmentCount: number }[] } | null} */
	let loadedGerber = $state(null);
	/** @type {'top' | 'bottom'} */
	let gerberLayerView = $state('top');
	let showGerberCopperFill = $state(true);
	/** @type {import('#lib/utils/gerberParser.js').GerberPad[]} */
	let connectedPeerPads = $state([]);
	/** @type {import('#lib/utils/gerberParser.js').GerberTrace[]} */
	let connectedTrackTraces = $state([]);
	let padConnectionMsg = $state('');
	/** @type {GerberReportRow[]} */
	let gerberReport = $state([]);
	let isTestingGerber = $state(false);
	let gerberTestProgress = $state('');
	/** @type {HTMLInputElement | null} */
	let gerberFileInput = $state(null);

	/** @type {HTMLDivElement | null} */
	let containerEl = $state(null);
	/** @type {HTMLCanvasElement | null} */
	let canvasEl = $state(null);
	/** @type {HTMLCanvasElement | null} */
	let offscreenCopperEl = null;

	let view = $state({ width: 640, height: 520, scale: 18.5, cx: 320, cy: 260 });

	/** @param {{ x: number, y: number }} pt @param {number} thetaRad */
	function rotateVec(pt, thetaRad) {
		const c = Math.cos(thetaRad);
		const s = Math.sin(thetaRad);
		return {
			x: pt.x * c - pt.y * s,
			y: pt.x * s + pt.y * c
		};
	}

	/** @param {number} thDeg @param {number} sMm */
	function getStagePose(thDeg, sMm) {
		const thetaRad = (thDeg * Math.PI) / 180;
		// PCB moves left/right along X-axis (unrotated), Needles rotate around world (0,0)
		const cx = sMm;
		const cy = 0;
		return {
			thetaRad,
			railAngleRad: 0,
			cx,
			cy,
			p1World: { x: cx + pad1.x, y: cy + pad1.y },
			p2World: { x: cx + pad2.x, y: cy + pad2.y }
		};
	}

	/** @param {{ x: number, y: number }} worldPt @param {number} thDeg @param {number} sMm */
	function worldToPcbLocal(worldPt, thDeg, sMm) {
		void thDeg;
		return { x: worldPt.x - sMm, y: worldPt.y };
	}

	/** @param {number} wx @param {number} wy */
	function worldToScreen(wx, wy) {
		const s = view.scale * cadZoom;
		return { x: view.cx + cadPanX + wx * s, y: view.cy + cadPanY + wy * s };
	}

	/** @param {number} sx @param {number} sy */
	function screenToWorld(sx, sy) {
		const s = view.scale * cadZoom;
		return { x: (sx - view.cx - cadPanX) / s, y: (sy - view.cy - cadPanY) / s };
	}

	let activePcbW = $derived(loadedGerber ? loadedGerber.widthMm : PCB_HALF_W * 2);
	let activePcbH = $derived(loadedGerber ? loadedGerber.heightMm : PCB_HALF_W * 2);
	let dynamicSlideLimit = $derived(Math.max(SLIDE_LIMIT_MM, Number((activePcbW * 0.75).toFixed(1))));

	// Center the N×N needle matrix at (0, 0) in local needle-bed space, spaced strictly at 2.54 mm pitch
	let LOCAL_NEEDLES = $derived.by(() => {
		const halfSpan = ((needleGridSize - 1) * PITCH) * 0.5;
		/** @type {Needle[]} */
		const list = [];
		for (let r = 0; r < needleGridSize; r++) {
			for (let c = 0; c < needleGridSize; c++) {
				const id = r * needleGridSize + c + 1;
				list.push({
					id,
					label: `N${id}`,
					rc: `R${r + 1}C${c + 1}`,
					row: r + 1,
					col: c + 1,
					x: Number((-halfSpan + c * PITCH).toFixed(4)),
					y: Number((-halfSpan + r * PITCH).toFixed(4))
				});
			}
		}
		return list;
	});

	// Rotated needle world positions for the current thetaDeg (-90° .. +90°)
	let NEEDLES = $derived.by(() => {
		const thRad = (thetaDeg * Math.PI) / 180;
		return LOCAL_NEEDLES.map((n) => {
			const rw = rotateVec(n, thRad);
			return { ...n, x: rw.x, y: rw.y };
		});
	});

	let captureRadius = $derived(NEEDLE_RADIUS + padRadius);
	let currentLim = $derived(ROTATION_LIMITS[rotLimit]);
	let currentPose = $derived(getStagePose(thetaDeg, slideMm));
	let padDistance = $derived(Math.hypot(pad2.x - pad1.x, pad2.y - pad1.y));

	/** @param {{ x: number, y: number }} pt */
	function findNearestNeedle(pt) {
		let best = NEEDLES[0];
		let minDist = Infinity;
		for (const n of NEEDLES) {
			const d = Math.hypot(pt.x - n.x, pt.y - n.y);
			if (d < minDist) {
				minDist = d;
				best = n;
			}
		}
		return { needle: best, dist: minDist, hit: minDist <= captureRadius };
	}

	let hit1 = $derived(findNearestNeedle(currentPose.p1World));
	let hit2 = $derived(findNearestNeedle(currentPose.p2World));

	/** @param {number} rawDeg */
	function normalizeAnglesInLimit(rawDeg) {
		const lim = ROTATION_LIMITS[rotLimit];
		/** @type {number[]} */
		const results = [];
		for (let k = -2; k <= 2; k++) {
			const cand = Number((rawDeg + k * 360).toFixed(2));
			if (cand >= lim.min - 0.05 && cand <= lim.max + 0.05) {
				const clamped = Math.max(lim.min, Math.min(lim.max, cand));
				if (!results.some((v) => Math.abs(v - clamped) < 0.05)) {
					results.push(Number(clamped.toFixed(1)));
				}
			}
		}
		return results;
	}

	/** @param {number} deg */
	function wrapTo180(deg) {
		let a = deg;
		while (a > 180) a -= 360;
		while (a <= -180) a += 360;
		return Number(a.toFixed(1));
	}

	/** @param {Needle} nA @param {Needle} nB @param {number} thDeg */
	function solveOptimalSlideForPair(nA, nB, thDeg) {
		const thetaRad = (thDeg * Math.PI) / 180;
		const rwA = rotateVec(nA, thetaRad);
		const rwB = rotateVec(nB, thetaRad);
		// PCB slides left/right along X-axis: slideMm + pad.x ≈ rw.x
		const sRaw = 0.5 * ((rwA.x - pad1.x) + (rwB.x - pad2.x));
		return Number(Math.max(-dynamicSlideLimit, Math.min(dynamicSlideLimit, sRaw)).toFixed(2));
	}

	let solutions = $derived.by(() => {
		const capR = captureRadius;
		const padSpan = padDistance;
		const localAngle = Math.atan2(pad2.y - pad1.y, pad2.x - pad1.x);
		/** @type {AlignSolution[]} */
		const candidates = [];

		// If matrix is very large (e.g. 24x24 or 32x32), filter needles within Y-band of pad1/pad2 first
		const yBand = capR + 1.0;
		const sourceNeedles = LOCAL_NEEDLES;

		for (const nA of sourceNeedles) {
			for (const nB of sourceNeedles) {
				if (nA.id === nB.id) continue;
				const worldDist = Math.hypot(nB.x - nA.x, nB.y - nA.y);
				if (sourceNeedles.length > 25 && Math.abs(worldDist - padSpan) > capR * 2.5) continue;

				const localNeedleAngle = Math.atan2(nB.y - nA.y, nB.x - nA.x);
				// Rotate needles by thetaDeg so R(theta)*(nB - nA) aligns with (pad2 - pad1)
				const rawThetaDeg = ((localAngle - localNeedleAngle) * 180) / Math.PI;
				const reachableAngles = normalizeAnglesInLimit(rawThetaDeg);

				if (reachableAngles.length > 0) {
					for (const th of reachableAngles) {
						const thetaRad = (th * Math.PI) / 180;
						const rwA = rotateVec(nA, thetaRad);
						const rwB = rotateVec(nB, thetaRad);
						if (sourceNeedles.length > 100 && (Math.abs(rwA.y - pad1.y) > yBand || Math.abs(rwB.y - pad2.y) > yBand)) {
							continue;
						}
						const s = solveOptimalSlideForPair(nA, nB, th);
						const err1 = Math.hypot(s + pad1.x - rwA.x, pad1.y - rwA.y);
						const err2 = Math.hypot(s + pad2.x - rwB.x, pad2.y - rwB.y);
						const maxErr = Math.max(err1, err2);
						const totalErr = err1 + err2;
						const isLocked = err1 <= capR && err2 <= capR;
						candidates.push({
							nA,
							nB,
							thetaDeg: th,
							slideMm: s,
							err1,
							err2,
							maxErr: Number(maxErr.toFixed(2)),
							totalErr: Number(totalErr.toFixed(2)),
							reachable: true,
							locked: isLocked,
							status: isLocked ? 'LOCKED (BOTH PADS)' : 'CLOSEST FIT'
						});
						if (candidates.length >= 400) break;
					}
				} else if (sourceNeedles.length <= 100) {
					const blockedTheta = wrapTo180(rawThetaDeg);
					const thetaRad = (blockedTheta * Math.PI) / 180;
					const rwA = rotateVec(nA, thetaRad);
					const rwB = rotateVec(nB, thetaRad);
					const s = solveOptimalSlideForPair(nA, nB, blockedTheta);
					const err1 = Math.hypot(s + pad1.x - rwA.x, pad1.y - rwA.y);
					const err2 = Math.hypot(s + pad2.x - rwB.x, pad2.y - rwB.y);
					candidates.push({
						nA,
						nB,
						thetaDeg: blockedTheta,
						slideMm: s,
						err1,
						err2,
						maxErr: Number(Math.max(err1, err2).toFixed(2)),
						totalErr: Number((err1 + err2).toFixed(2)),
						reachable: false,
						locked: false,
						status: 'BLOCKED BY 180° LIMIT'
					});
				}
				if (candidates.length >= 400) break;
			}
			if (candidates.length >= 400) break;
		}

		candidates.sort((a, b) => {
			if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
			if (a.locked !== b.locked) return a.locked ? -1 : 1;
			if (Math.abs(a.maxErr - b.maxErr) > 0.04) return a.maxErr - b.maxErr;
			if (Math.abs(a.totalErr - b.totalErr) > 0.04) return a.totalErr - b.totalErr;
			return Math.abs(a.slideMm) - Math.abs(b.slideMm);
		});
		return candidates;
	});

	let lockedCount = $derived(solutions.filter((s) => s.reachable && s.locked).length);
	let reachableCount = $derived(solutions.filter((s) => s.reachable).length);
	let displaySolutions = $derived(solutions.slice(0, 16));

	/** @param {{ x: number, y: number }} localPad */
	function solveSinglePadAlignment(localPad) {
		let best = null;
		const distFromOrigin = Math.hypot(localPad.x, localPad.y);

		for (const needle of LOCAL_NEEDLES) {
			const needleR = Math.hypot(needle.x, needle.y);
			if (Math.abs(needleR) < 0.05 && Math.abs(localPad.y) > captureRadius) continue;

			// Find thetaDeg where rotated needle.y ≈ localPad.y
			const ratio = needleR > 0.01 ? Math.max(-1, Math.min(1, localPad.y / needleR)) : 0;
			const targetAngleDeg =
				distFromOrigin < 0.05 || needleR < 0.05
					? thetaDeg
					: ((Math.asin(ratio) - Math.atan2(needle.y, needle.x)) * 180) / Math.PI;
			const reachableAngles = normalizeAnglesInLimit(targetAngleDeg);

			for (const th of reachableAngles) {
				const rw = rotateVec(needle, (th * Math.PI) / 180);
				const sRaw = rw.x - localPad.x;
				const sClamped = Math.max(-dynamicSlideLimit, Math.min(dynamicSlideLimit, sRaw));
				const err = Math.hypot(sClamped + localPad.x - rw.x, localPad.y - rw.y);

				if (
					!best ||
					err < best.err - 0.01 ||
					(Math.abs(err - best.err) <= 0.01 && Math.abs(sClamped) < Math.abs(best.slideMm))
				) {
					best = {
						needle,
						thetaDeg: Number(th.toFixed(1)),
						slideMm: Number(sClamped.toFixed(2)),
						err: Number(err.toFixed(2))
					};
				}
			}
		}
		return best;
	}

	/**
	 * @param {CanvasRenderingContext2D} ctx
	 * @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2
	 * @param {string} color @param {number} [lineWidth] @param {number} [headLen]
	 */
	function drawArrow(ctx, x1, y1, x2, y2, color, lineWidth = 1.6, headLen = 8) {
		const angle = Math.atan2(y2 - y1, x2 - x1);
		ctx.save();
		ctx.strokeStyle = color;
		ctx.fillStyle = color;
		ctx.lineWidth = lineWidth;
		ctx.beginPath();
		ctx.moveTo(x1, y1);
		ctx.lineTo(x2, y2);
		ctx.stroke();

		ctx.beginPath();
		ctx.moveTo(x2, y2);
		ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
		ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
		ctx.closePath();
		ctx.fill();
		ctx.restore();
	}

	function renderCanvas() {
		if (!canvasEl) return;
		const ctx = canvasEl.getContext('2d');
		if (!ctx) return;

		const dpr = window.devicePixelRatio || 1;
		const targetW = Math.round(view.width * dpr);
		const targetH = Math.round(view.height * dpr);
		if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
			canvasEl.width = targetW;
			canvasEl.height = targetH;
		}

		ctx.save();
		ctx.scale(dpr, dpr);
		ctx.clearRect(0, 0, view.width, view.height);

		const pose = currentPose;
		const effScale = view.scale * cadZoom;
		const effCx = view.cx + cadPanX;
		const effCy = view.cy + cadPanY;

		// 1. Background Engineering Grid (2.54 mm major & 1.27 mm sub-grid)
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, view.width, view.height);

		const stepSub = PITCH * 0.5;
		const minWorldX = -effCx / effScale;
		const maxWorldX = (view.width - effCx) / effScale;
		const minWorldY = -effCy / effScale;
		const maxWorldY = (view.height - effCy) / effScale;

		ctx.lineWidth = 1;
		for (let gx = Math.floor(minWorldX / stepSub) * stepSub; gx <= maxWorldX; gx += stepSub) {
			const sx = effCx + gx * effScale;
			const isMajor = Math.abs(Math.round(gx / PITCH) * PITCH - gx) < 0.01;
			ctx.strokeStyle = isMajor ? 'rgba(15, 20, 17, 0.10)' : 'rgba(15, 20, 17, 0.04)';
			ctx.beginPath();
			ctx.moveTo(sx, 0);
			ctx.lineTo(sx, view.height);
			ctx.stroke();
		}
		for (let gy = Math.floor(minWorldY / stepSub) * stepSub; gy <= maxWorldY; gy += stepSub) {
			const sy = effCy + gy * effScale;
			const isMajor = Math.abs(Math.round(gy / PITCH) * PITCH - gy) < 0.01;
			ctx.strokeStyle = isMajor ? 'rgba(15, 20, 17, 0.10)' : 'rgba(15, 20, 17, 0.04)';
			ctx.beginPath();
			ctx.moveTo(0, sy);
			ctx.lineTo(view.width, sy);
			ctx.stroke();
		}

		// 2. 180° Servo Window & Hard-Stop Dead-Zone Shading
		const lim = currentLim;
		const sectorR = 11.4 * effScale;
		if (rotLimit !== 'full360') {
			const minRad = (lim.min * Math.PI) / 180;
			const maxRad = (lim.max * Math.PI) / 180;

			ctx.save();
			ctx.beginPath();
			ctx.moveTo(effCx, effCy);
			ctx.arc(effCx, effCy, sectorR, minRad, maxRad, false);
			ctx.closePath();
			ctx.fillStyle = 'rgba(22, 163, 74, 0.05)';
			ctx.fill();
			ctx.strokeStyle = 'rgba(22, 163, 74, 0.35)';
			ctx.lineWidth = 1.2;
			ctx.stroke();

			ctx.beginPath();
			ctx.moveTo(effCx, effCy);
			ctx.arc(effCx, effCy, sectorR, maxRad, minRad + Math.PI * 2, false);
			ctx.closePath();
			ctx.fillStyle = 'rgba(220, 38, 38, 0.06)';
			ctx.fill();
			ctx.setLineDash([5, 4]);
			ctx.strokeStyle = 'rgba(220, 38, 38, 0.35)';
			ctx.stroke();
			ctx.restore();

			ctx.fillStyle = '#DC2626';
			ctx.font = '700 10px "Ubuntu Mono", monospace';
			ctx.fillText(`180° SERVO WINDOW [${lim.min}° .. +${lim.max}°] — SHADED RED = HARD STOP`, 14, 20);
		} else {
			ctx.fillStyle = '#47554E';
			ctx.font = '700 10px "Ubuntu Mono", monospace';
			ctx.fillText('ROTATION LIMIT: FULL 360° UNRESTRICTED (-180° .. +180°)', 14, 20);
		}

		// 3. World Reference Crosshair at (0, 0)
		ctx.save();
		ctx.setLineDash([4, 4]);
		ctx.strokeStyle = 'rgba(15, 20, 17, 0.3)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(effCx - 14.5 * effScale, effCy);
		ctx.lineTo(effCx + 14.5 * effScale, effCy);
		ctx.moveTo(effCx, effCy - 12 * effScale);
		ctx.lineTo(effCx, effCy + 12 * effScale);
		ctx.stroke();
		ctx.restore();

		ctx.fillStyle = '#0F1411';
		ctx.beginPath();
		ctx.arc(effCx, effCy, 3, 0, Math.PI * 2);
		ctx.fill();
		ctx.font = '600 10px "Ubuntu Mono", monospace';
		ctx.fillText('World (0,0)', effCx + 6, effCy - 6);

		// 4. Live Angle Protractor Wedge at Origin
		if (Math.abs(thetaDeg) >= 0.3) {
			const arcR = 2.7 * effScale;
			ctx.save();
			ctx.beginPath();
			ctx.moveTo(effCx, effCy);
			ctx.arc(effCx, effCy, arcR, 0, pose.thetaRad, thetaDeg < 0);
			ctx.closePath();
			ctx.fillStyle = 'rgba(22, 163, 74, 0.14)';
			ctx.fill();
			ctx.strokeStyle = '#16A34A';
			ctx.lineWidth = 1.5;
			ctx.stroke();
			ctx.restore();
		}
		const midAngle = pose.thetaRad * 0.5;
		const lblR = Math.abs(thetaDeg) < 0.3 ? 1.8 * effScale : 3.4 * effScale;
		ctx.fillStyle = '#15803D';
		ctx.font = '700 11px "Ubuntu Mono", monospace';
		ctx.fillText(
			`θ = ${thetaDeg.toFixed(1)}°`,
			effCx + lblR * Math.cos(midAngle) + 4,
			effCy + lblR * Math.sin(midAngle) - 4
		);

		// 5. 1-Axis Linear Guide Rail
		ctx.save();
		ctx.translate(effCx, effCy);
		ctx.rotate(pose.railAngleRad);

		const railHalfPx = 14.2 * effScale;
		ctx.strokeStyle = 'rgba(15, 20, 17, 0.12)';
		ctx.lineWidth = 8;
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo(-railHalfPx, 0);
		ctx.lineTo(railHalfPx, 0);
		ctx.stroke();

		ctx.setLineDash([7, 4]);
		ctx.strokeStyle = '#0F1411';
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.moveTo(-railHalfPx, 0);
		ctx.lineTo(railHalfPx, 0);
		ctx.stroke();
		ctx.setLineDash([]);

		for (let k = -5; k <= 5; k++) {
			const tx = k * PITCH * effScale;
			ctx.strokeStyle = k === 0 ? '#0F1411' : 'rgba(15, 20, 17, 0.4)';
			ctx.lineWidth = k === 0 ? 2 : 1.1;
			ctx.beginPath();
			ctx.moveTo(tx, k === 0 ? -6 : -3.5);
			ctx.lineTo(tx, k === 0 ? 6 : 3.5);
			ctx.stroke();
		}

		drawArrow(ctx, railHalfPx - 16, 0, railHalfPx + 6, 0, '#0F1411', 1.8, 8);
		ctx.fillStyle = '#0F1411';
		ctx.font = '700 10px "Ubuntu Mono", monospace';
		ctx.fillText('+Axis (s)', railHalfPx - 48, -9);
		ctx.restore();

		// 6. Translucent Green FR4 PCB Under Test (Slides Left/Right along X-axis, unrotated)
		const pcbCenterScreen = worldToScreen(pose.cx, pose.cy);
		ctx.save();
		ctx.translate(pcbCenterScreen.x, pcbCenterScreen.y);

		const pcbW = activePcbW * effScale;
		const pcbH = activePcbH * effScale;
		const cornerR = 0.65 * effScale;

		ctx.beginPath();
		ctx.roundRect(-pcbW * 0.5, -pcbH * 0.5, pcbW, pcbH, cornerR);
		ctx.fillStyle = 'rgba(22, 163, 74, 0.14)';
		ctx.fill();
		ctx.strokeStyle = '#15803D';
		ctx.lineWidth = 2;
		ctx.stroke();

		ctx.fillStyle = 'rgba(21, 128, 61, 0.35)';
		for (let gx = -2; gx <= 2; gx++) {
			for (let gy = -2; gy <= 2; gy++) {
				ctx.beginPath();
				ctx.arc(gx * PITCH * effScale, gy * PITCH * effScale, 1.4, 0, Math.PI * 2);
				ctx.fill();
			}
		}

		if (loadedGerber) {
			const halfW = loadedGerber.widthMm * 0.5;
			const halfH = loadedGerber.heightMm * 0.5;

			if (loadedGerber.outlineTraces.length > 0) {
				ctx.save();
				ctx.strokeStyle = '#0F1411';
				ctx.lineWidth = 2;
				ctx.lineCap = 'round';
				ctx.beginPath();
				for (const ot of loadedGerber.outlineTraces) {
					ctx.moveTo((ot.x1Mm - halfW) * effScale, (ot.y1Mm - halfH) * effScale);
					ctx.lineTo((ot.x2Mm - halfW) * effScale, (ot.y2Mm - halfH) * effScale);
				}
				ctx.stroke();
				ctx.restore();
			}

			/** @param {'top' | 'bottom'} side @param {string} color */
			const drawSideCopper = (side, color) => {
				if (!loadedGerber) return;
				if (!offscreenCopperEl) {
					offscreenCopperEl = document.createElement('canvas');
				}
				const ow = Math.round(view.width * dpr);
				const oh = Math.round(view.height * dpr);
				if (offscreenCopperEl.width !== ow || offscreenCopperEl.height !== oh) {
					offscreenCopperEl.width = ow;
					offscreenCopperEl.height = oh;
				}
				const octx = offscreenCopperEl.getContext('2d');
				if (!octx) return;

				octx.save();
				octx.setTransform(1, 0, 0, 1, 0, 0);
				octx.clearRect(0, 0, ow, oh);
				octx.scale(dpr, dpr);
				octx.translate(pcbCenterScreen.x, pcbCenterScreen.y);

				if (showGerberCopperFill) {
					for (const poly of loadedGerber.polygons) {
						if ((poly.side ?? 'top') !== side || poly.points.length < 3) continue;
						octx.globalCompositeOperation = poly.polarity === 'clear' ? 'destination-out' : 'source-over';
						octx.fillStyle = color;
						octx.beginPath();
						octx.moveTo((poly.points[0].xMm - halfW) * effScale, (poly.points[0].yMm - halfH) * effScale);
						for (let i = 1; i < poly.points.length; i++) {
							octx.lineTo((poly.points[i].xMm - halfW) * effScale, (poly.points[i].yMm - halfH) * effScale);
						}
						octx.closePath();
						octx.fill();
					}
				}

				octx.lineCap = 'round';
				octx.lineJoin = 'round';
				for (const rt of loadedGerber.traces) {
					if ((rt.side ?? 'top') !== side) continue;
					octx.globalCompositeOperation = rt.polarity === 'clear' ? 'destination-out' : 'source-over';
					octx.strokeStyle = color;
					octx.lineWidth = Math.max(1.1, rt.widthMm * effScale);
					const x1 = (rt.x1Mm - halfW) * effScale;
					const y1 = (rt.y1Mm - halfH) * effScale;
					const x2 = (rt.x2Mm - halfW) * effScale;
					const y2 = (rt.y2Mm - halfH) * effScale;
					octx.beginPath();
					if (!rt.arcDir || rt.arcDir === 'line' || (rt.iMm === 0 && rt.jMm === 0)) {
						octx.moveTo(x1, y1);
						octx.lineTo(x2, y2);
					} else {
						const cx = x1 + (rt.iMm ?? 0) * effScale;
						const cy = y1 + (rt.jMm ?? 0) * effScale;
						const r = Math.hypot(x1 - cx, y1 - cy);
						if (r < 0.5) {
							octx.moveTo(x1, y1);
							octx.lineTo(x2, y2);
						} else {
							octx.moveTo(x1, y1);
							octx.arc(cx, cy, r, Math.atan2(y1 - cy, x1 - cx), Math.atan2(y2 - cy, x2 - cx), rt.arcDir === 'ccw');
						}
					}
					octx.stroke();
				}
				octx.restore();

				ctx.save();
				ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
				ctx.drawImage(offscreenCopperEl, 0, 0, view.width, view.height);
				ctx.restore();
			};

			if (gerberLayerView === 'bottom') {
				drawSideCopper('bottom', 'rgba(220, 38, 38, 0.55)');
			} else {
				drawSideCopper('top', 'rgba(22, 163, 74, 0.55)');
			}

			// Highlight connected track path from clicked pad
			if (connectedTrackTraces.length > 0) {
				ctx.save();
				ctx.strokeStyle = '#0F1411';
				ctx.lineWidth = Math.max(2.6, 0.35 * effScale);
				ctx.setLineDash([4, 4]);
				ctx.lineCap = 'round';
				ctx.beginPath();
				for (const ct of connectedTrackTraces) {
					ctx.moveTo((ct.x1Mm - halfW) * effScale, (ct.y1Mm - halfH) * effScale);
					ctx.lineTo((ct.x2Mm - halfW) * effScale, (ct.y2Mm - halfH) * effScale);
				}
				ctx.stroke();
				ctx.restore();
			}

			const peerSet = new Set(connectedPeerPads.map((p) => p.id));
			for (const gp of loadedGerber.pads) {
				if ((gp.side ?? 'top') !== gerberLayerView) continue;
				const isBot = gp.side === 'bottom';
				const isPeer = peerSet.has(gp.id);
				const gx = (gp.xMm - halfW) * effScale;
				const gy = (gp.yMm - halfH) * effScale;
				const gr = Math.max(2.5, (gp.wMm * 0.5) * effScale);
				ctx.beginPath();
				ctx.arc(gx, gy, gr, 0, Math.PI * 2);
				ctx.fillStyle = isPeer
					? 'rgba(22, 163, 74, 0.55)'
					: isBot
						? 'rgba(220, 38, 38, 0.35)'
						: 'rgba(22, 163, 74, 0.28)';
				ctx.fill();
				ctx.strokeStyle = isPeer ? '#0F1411' : isBot ? '#B91C1C' : 'rgba(21, 128, 61, 0.8)';
				ctx.lineWidth = isPeer ? 2.2 : 1.1;
				ctx.stroke();
			}
		} else {
			const holeOff = (PCB_HALF_W - 0.75) * effScale;
			[
				[-1, -1],
				[1, -1],
				[-1, 1],
				[1, 1]
			].forEach(([sx, sy]) => {
				ctx.beginPath();
				ctx.arc(sx * holeOff, sy * holeOff, 0.25 * effScale, 0, Math.PI * 2);
				ctx.fillStyle = '#ffffff';
				ctx.fill();
				ctx.strokeStyle = '#15803D';
				ctx.lineWidth = 1.2;
				ctx.stroke();
			});
		}

		ctx.fillStyle = '#15803D';
		ctx.font = '700 9.5px "Ubuntu Mono", monospace';
		ctx.fillText(
			loadedGerber ? `${loadedGerber.name} (${activePcbW}×${activePcbH} mm)` : 'LOAD GERBER (.ZIP / .GBR) TO DETECT PADS',
			-pcbW * 0.5 + 8,
			-pcbH * 0.5 + 14
		);

		const p1Px = { x: pad1.x * effScale, y: pad1.y * effScale };
		const p2Px = { x: pad2.x * effScale, y: pad2.y * effScale };

		if (hasPads) {
			const padRadiusPx = padRadius * effScale;
			[
				{ px: p1Px, label: 'PAD A', isHit: hit1.hit, labelBelow: true },
				{ px: p2Px, label: 'PAD B', isHit: hit2.hit, labelBelow: false }
			].forEach((pad) => {
				ctx.save();
				ctx.setLineDash([3, 3]);
				ctx.beginPath();
				ctx.arc(pad.px.x, pad.px.y, padRadiusPx + 4, 0, Math.PI * 2);
				ctx.strokeStyle = pad.isHit ? '#16A34A' : '#DC2626';
				ctx.lineWidth = 1.4;
				ctx.stroke();
				ctx.restore();

				ctx.beginPath();
				ctx.arc(pad.px.x, pad.px.y, padRadiusPx, 0, Math.PI * 2);
				ctx.fillStyle = pad.isHit ? 'rgba(22, 163, 74, 0.38)' : 'rgba(220, 38, 38, 0.25)';
				ctx.fill();
				ctx.strokeStyle = pad.isHit ? '#15803D' : '#B91C1C';
				ctx.lineWidth = 2;
				ctx.stroke();

				const tagW = 42;
				const tagH = 14;
				const tagY = pad.labelBelow ? pad.px.y + padRadiusPx + 6 : pad.px.y - padRadiusPx - 20;
				ctx.fillStyle = '#0F1411';
				ctx.beginPath();
				ctx.roundRect(pad.px.x - tagW * 0.5, tagY, tagW, tagH, 4);
				ctx.fill();
				ctx.fillStyle = '#FFFFFF';
				ctx.font = '700 9.5px "Ubuntu Mono", monospace';
				ctx.textAlign = 'center';
				ctx.fillText(pad.label, pad.px.x, tagY + 10.5);
				ctx.textAlign = 'left';
			});
		}

		// Sliding Carriage Block & Pivot Bearing at O_pcb
		ctx.fillStyle = '#FFFFFF';
		ctx.strokeStyle = '#0F1411';
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.roundRect(-10, -10, 20, 20, 4);
		ctx.fill();
		ctx.stroke();

		ctx.fillStyle = '#16A34A';
		ctx.beginPath();
		ctx.arc(0, 0, 3.8, 0, Math.PI * 2);
		ctx.fill();

		ctx.fillStyle = '#0F1411';
		ctx.font = '700 10px "Ubuntu Mono", monospace';
		ctx.fillText('O_pcb', -36, -13);

		ctx.restore();

		// 7. Nearest-Needle Error Vector Dashed Arrows (only when Gerber pads are active)
		if (hasPads) {
			[
				{ info: hit1, pt: pose.p1World },
				{ info: hit2, pt: pose.p2World }
			].forEach(({ info, pt }) => {
				if (!info.hit && info.dist < 8.5) {
					const sFrom = worldToScreen(pt.x, pt.y);
					const sTo = worldToScreen(info.needle.x, info.needle.y);
					ctx.save();
					ctx.setLineDash([4, 3]);
					drawArrow(ctx, sFrom.x, sFrom.y, sTo.x, sTo.y, '#DC2626', 1.5, 7);
					ctx.restore();
				}
			});
		}

		// 8. Static N×N Test Needles (Anchored at top-left of PCB, 2.54 mm fixed pitch)
		const needlePxR = Math.max(4, NEEDLE_RADIUS * effScale);
		NEEDLES.forEach((n) => {
			const sp = worldToScreen(n.x, n.y);
			const isHit = hasPads && ((hit1.hit && hit1.needle.id === n.id) || (hit2.hit && hit2.needle.id === n.id));

			if (isHit) {
				ctx.beginPath();
				ctx.arc(sp.x, sp.y, needlePxR + 6, 0, Math.PI * 2);
				ctx.fillStyle = 'rgba(22, 163, 74, 0.25)';
				ctx.fill();
				ctx.strokeStyle = '#16A34A';
				ctx.lineWidth = 1.6;
				ctx.stroke();
			}

			ctx.beginPath();
			ctx.arc(sp.x, sp.y, needlePxR, 0, Math.PI * 2);
			ctx.fillStyle = isHit ? '#16A34A' : '#FFFFFF';
			ctx.fill();
			ctx.strokeStyle = isHit ? '#15803D' : '#0F1411';
			ctx.lineWidth = 1.8;
			ctx.stroke();

			if (needleGridSize <= 8 || isHit || cadZoom >= 1.5) {
				ctx.fillStyle = isHit ? '#15803D' : '#0F1411';
				ctx.font = '700 9px "Ubuntu Mono", monospace';
				ctx.textAlign = 'center';
				ctx.fillText(n.label, sp.x, sp.y - needlePxR - 4);
				ctx.textAlign = 'left';
			}
		});

		// 9. Scale Bar
		const sbX = 16;
		const sbY = view.height - 16;
		const pitchPx = PITCH * effScale;
		ctx.strokeStyle = '#0F1411';
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(sbX, sbY);
		ctx.lineTo(sbX + pitchPx, sbY);
		ctx.moveTo(sbX, sbY - 4);
		ctx.lineTo(sbX, sbY + 4);
		ctx.moveTo(sbX + pitchPx, sbY - 4);
		ctx.lineTo(sbX + pitchPx, sbY + 4);
		ctx.stroke();

		ctx.fillStyle = '#0F1411';
		ctx.font = '600 10px "Ubuntu Mono", monospace';
		ctx.fillText('1 Pitch = 2.54 mm', sbX + pitchPx + 8, sbY + 3.5);

		// 10. Live Step Animation Banner
		if (animStepBanner) {
			const bw = Math.min(view.width - 32, 430);
			const bx = (view.width - bw) * 0.5;
			const by = view.height - 52;
			ctx.fillStyle = 'rgba(15, 20, 17, 0.92)';
			ctx.beginPath();
			ctx.roundRect(bx, by, bw, 28, 8);
			ctx.fill();

			ctx.fillStyle = '#DCFCE7';
			ctx.font = '700 11px "Ubuntu Mono", monospace';
			ctx.textAlign = 'center';
			ctx.fillText(animStepBanner, view.width * 0.5, by + 18);
			ctx.textAlign = 'left';
		}

		ctx.restore();
	}

	function resizeCanvas() {
		if (!containerEl) return;
		const rect = containerEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		view = {
			width: rect.width,
			height: rect.height,
			scale: Math.min(rect.width / 32.0, rect.height / 26.0),
			cx: rect.width * 0.5,
			cy: rect.height * 0.5
		};
	}

	onMount(() => {
		resizeCanvas();
		window.addEventListener('resize', resizeCanvas);
		loadGerberHistory().then((items) => {
			cachedGerbers = items;
			if (items.length > 0 && !loadedGerber) {
				handleSelectCachedGerber(items[0].id);
			}
		});
		return () => window.removeEventListener('resize', resizeCanvas);
	});

	$effect(() => {
		void view;
		void mode;
		void rotLimit;
		void thetaDeg;
		void slideMm;
		void pad1;
		void pad2;
		void padRadius;
		void animStepBanner;
		void loadedGerber;
		void gerberLayerView;
		void showGerberCopperFill;
		void needleGridSize;
		void cadZoom;
		void cadPanX;
		void cadPanY;
		const raf = requestAnimationFrame(renderCanvas);
		return () => cancelAnimationFrame(raf);
	});

	/** @param {number} val */
	function applySnap(val) {
		if (snapMm <= 0) return Number(val.toFixed(2));
		return Number((Math.round(val / snapMm) * snapMm).toFixed(2));
	}

	/** @param {number} val */
	function clampPadCoord(val) {
		const bound = Math.max(PCB_PAD_BOUND, activePcbW * 0.5, activePcbH * 0.5);
		return Math.max(-bound, Math.min(bound, val));
	}

	/** @param {PointerEvent} e */
	function getCanvasMousePos(e) {
		if (!canvasEl) return { x: 0, y: 0 };
		const rect = canvasEl.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	/**
	 * Select a Gerber pad, trace its connected peers on the active layer, and assign PAD A & PAD B.
	 * @param {import('#lib/utils/gerberParser.js').GerberPad} clickedPad
	 */
	function selectGerberPadAndTracePeers(clickedPad) {
		if (!loadedGerber) return;
		const halfW = loadedGerber.widthMm * 0.5;
		const halfH = loadedGerber.heightMm * 0.5;

		selectedPadAId = clickedPad.id;
		pad1 = {
			x: Number((clickedPad.xMm - halfW).toFixed(2)),
			y: Number((clickedPad.yMm - halfH).toFixed(2))
		};

		// Filter pads & traces strictly to the active layer
		const layerPads = loadedGerber.pads.filter((p) => (p.side ?? 'top') === gerberLayerView);
		const layerTraces = loadedGerber.traces.filter(
			(t) => t.polarity !== 'clear' && (t.side ?? 'top') === gerberLayerView
		);

		const res = tracePadConnectivity(
			{ gerberPads: layerPads, rawGerberTraces: layerTraces },
			clickedPad
		);

		const peers = layerPads.filter((p) => p.id !== clickedPad.id && res.connectedPadIds.has(p.id));
		connectedPeerPads = peers;
		connectedTrackTraces = res.connectedRawTraces;

		if (peers.length > 0) {
			const firstPeer = peers[0];
			selectedPadBId = firstPeer.id;
			pad2 = {
				x: Number((firstPeer.xMm - halfW).toFixed(2)),
				y: Number((firstPeer.yMm - halfH).toFixed(2))
			};
			padConnectionMsg =
				peers.length === 1
					? `Found 1 connected pad (${firstPeer.id}) on ${gerberLayerView.toUpperCase()} — set as PAD A & PAD B.`
					: `Found ${peers.length} connected pads on ${gerberLayerView.toUpperCase()} — pick any peer below as PAD B.`;
		} else {
			padConnectionMsg = `No connected peer pads found for ${clickedPad.id} on ${gerberLayerView.toUpperCase()}.`;
		}
	}

	/** @param {PointerEvent} e */
	function handlePointerDown(e) {
		if (animating || !canvasEl) return;
		const screenPt = getCanvasMousePos(e);
		const worldPt = screenToWorld(screenPt.x, screenPt.y);
		const localPt = worldToPcbLocal(worldPt, thetaDeg, slideMm);

		// Check if user clicked a Gerber pad on the active layer
		if (loadedGerber && (tool === 'drag' || tool === 'place1' || tool === 'place2')) {
			const halfW = loadedGerber.widthMm * 0.5;
			const halfH = loadedGerber.heightMm * 0.5;
			let bestPad = null;
			let bestD = 1.4;
			for (const gp of visibleGerberPads) {
				const gx = gp.xMm - halfW;
				const gy = gp.yMm - halfH;
				const d = Math.hypot(localPt.x - gx, localPt.y - gy);
				if (d <= bestD) {
					bestD = d;
					bestPad = gp;
				}
			}
			if (bestPad) {
				if (tool === 'place2') {
					selectedPadBId = bestPad.id;
					pad2 = {
						x: Number((bestPad.xMm - halfW).toFixed(2)),
						y: Number((bestPad.yMm - halfH).toFixed(2))
					};
				} else {
					selectGerberPadAndTracePeers(bestPad);
				}
				return;
			}
		}

		if (tool === 'place1' || tool === 'place2') {
			if (Math.abs(localPt.x) <= activePcbW * 0.5 && Math.abs(localPt.y) <= activePcbH * 0.5) {
				const snapped = {
					x: clampPadCoord(applySnap(localPt.x)),
					y: clampPadCoord(applySnap(localPt.y))
				};
				if (tool === 'place1') pad1 = snapped;
				if (tool === 'place2') pad2 = snapped;
			}
			return;
		}

		const d1 = Math.hypot(worldPt.x - currentPose.p1World.x, worldPt.y - currentPose.p1World.y);
		const d2 = Math.hypot(worldPt.x - currentPose.p2World.x, worldPt.y - currentPose.p2World.y);
		const pickR = Math.max(1.15, padRadius + 0.45);
		if (hasPads && (d1 <= pickR || d2 <= pickR)) {
			draggingPad = d1 <= d2 ? 1 : 2;
			canvasEl.setPointerCapture(e.pointerId);
		} else {
			isPanningCanvas = true;
			panStartX = e.clientX - cadPanX;
			panStartY = e.clientY - cadPanY;
			canvasEl.setPointerCapture(e.pointerId);
		}
	}

	/** @param {PointerEvent} e */
	function handlePointerMove(e) {
		if (isPanningCanvas) {
			cadPanX = e.clientX - panStartX;
			cadPanY = e.clientY - panStartY;
			return;
		}
		if (!draggingPad || animating) return;
		const screenPt = getCanvasMousePos(e);
		const worldPt = screenToWorld(screenPt.x, screenPt.y);
		const localPt = worldToPcbLocal(worldPt, thetaDeg, slideMm);
		const snapped = {
			x: clampPadCoord(applySnap(localPt.x)),
			y: clampPadCoord(applySnap(localPt.y))
		};
		if (draggingPad === 1) pad1 = snapped;
		if (draggingPad === 2) pad2 = snapped;
	}

	/** @param {PointerEvent} e */
	function handlePointerUp(e) {
		if (isPanningCanvas && canvasEl) {
			isPanningCanvas = false;
			try {
				canvasEl.releasePointerCapture(e.pointerId);
			} catch {
				// Ignore
			}
		}
		if (draggingPad && canvasEl) {
			draggingPad = null;
			try {
				canvasEl.releasePointerCapture(e.pointerId);
			} catch {
				// Ignore
			}
		}
	}

	/** @param {number} val */
	function clampThetaToLimit(val) {
		const lim = ROTATION_LIMITS[rotLimit];
		const clamped = Math.max(lim.min, Math.min(lim.max, val));
		if (val < lim.min - 0.01 || val > lim.max + 0.01) {
			hardStopMsg = `MECHANICAL HARD STOP! [${lim.min}°, +${lim.max}°]`;
			hardStopActive = true;
		} else {
			hardStopMsg = `Range: [${lim.min}°, +${lim.max}°]`;
			hardStopActive = false;
		}
		return Number(clamped.toFixed(1));
	}

	/** @param {'full360' | 'limit180Center' | 'limit180Pos'} key */
	function setRotationLimit(key) {
		if (animating) return;
		rotLimit = key;
		thetaDeg = clampThetaToLimit(thetaDeg);
	}

	/** @param {'default' | 'diagonal' | 'offgrid'} preset */
	function applyPadPreset(preset) {
		if (animating) return;
		if (preset === 'default') {
			pad1 = { x: 1.27, y: 3.81 };
			pad2 = { x: 5.21, y: -2.54 };
		} else if (preset === 'diagonal') {
			pad1 = { x: -2.54, y: 2.54 };
			pad2 = { x: 2.85, y: -2.85 };
		} else {
			pad1 = { x: -3.2, y: 1.15 };
			pad2 = { x: 4.1, y: -1.85 };
		}
		thetaDeg = clampThetaToLimit(0.0);
		slideMm = 0.0;
		twoPassVisible = false;
	}

	function resetHome() {
		if (animating) return;
		thetaDeg = clampThetaToLimit(0.0);
		slideMm = 0.0;
		animStepBanner = '';
		twoPassVisible = false;
	}

	/** @param {number} ms */
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

	/**
	 * @param {number} startVal @param {number} endVal @param {number} durationMs
	 * @param {(v: number) => void} setter
	 */
	function animateScalar(startVal, endVal, durationMs, setter) {
		return new Promise((resolve) => {
			const startTime = performance.now();
			const step = (/** @type {number} */ now) => {
				const t = Math.min(1, (now - startTime) / durationMs);
				const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
				setter(startVal + (endVal - startVal) * ease);
				if (t < 1) {
					requestAnimationFrame(step);
				} else {
					setter(endVal);
					resolve(undefined);
				}
			};
			requestAnimationFrame(step);
		});
	}

	/** @param {number} targetTheta @param {number} targetSlide @param {string} [pairLabel] */
	async function animateToTarget(targetTheta, targetSlide, pairLabel = '') {
		if (animating) return;
		animating = true;
		const clampedTheta = clampThetaToLimit(targetTheta);

		animStepBanner = `STEP 1/2: ROTATING STAGE TO θ = ${clampedTheta.toFixed(1)}° (${pairLabel})`;
		await animateScalar(thetaDeg, clampedTheta, 480, (v) => {
			thetaDeg = Number(v.toFixed(1));
		});
		await sleep(160);

		animStepBanner = `STEP 2/2: SLIDING CENTER O_pcb ALONG AXIS TO s = ${targetSlide.toFixed(2)} mm`;
		await animateScalar(slideMm, targetSlide, 480, (v) => {
			slideMm = Number(v.toFixed(2));
		});

		animStepBanner = '';
		animating = false;
	}

	function triggerAutoAlign() {
		if (animating) return;
		const reachable = solutions.filter((s) => s.reachable);
		if (reachable.length > 0) {
			const best = reachable[0];
			animateToTarget(best.thetaDeg, best.slideMm, `${best.nA.label} & ${best.nB.label}`);
		}
	}

	async function triggerTwoPassProbe() {
		if (animating) return;
		const sol1 = solveSinglePadAlignment(pad1);
		const sol2 = solveSinglePadAlignment(pad2);
		if (!sol1 || !sol2) return;

		twoPassVisible = true;
		twoPassDone = false;
		twoPassStatus = 'PASS 1...';
		twoPassPass1Log = `Pass 1 (PAD 1): Rotating θ=${sol1.thetaDeg}°, sliding s=${sol1.slideMm}mm...`;
		twoPassPass2Log = 'Pass 2 (PAD 2): Waiting for Pass 1...';

		await animateToTarget(sol1.thetaDeg, sol1.slideMm, `PASS 1 → ${sol1.needle.label}`);
		twoPassPass1Log = `Pass 1 (PAD 1): CONTACT on ${sol1.needle.label} (${sol1.needle.rc}) | err=${sol1.err}mm`;

		twoPassStatus = 'PASS 2...';
		twoPassPass2Log = `Pass 2 (PAD 2): Rotating θ=${sol2.thetaDeg}°, sliding s=${sol2.slideMm}mm...`;
		await sleep(320);

		await animateToTarget(sol2.thetaDeg, sol2.slideMm, `PASS 2 → ${sol2.needle.label}`);
		twoPassPass2Log = `Pass 2 (PAD 2): CONTACT on ${sol2.needle.label} (${sol2.needle.rc}) | err=${sol2.err}mm`;
		twoPassStatus = 'COMPLETE';
		twoPassDone = true;
	}

	/**
	 * Load a parsed Gerber board onto the kinematic simulator stage.
	 * @param {string} name
	 * @param {number} widthMm
	 * @param {number} heightMm
	 * @param {import('#lib/utils/gerberParser.js').GerberPad[]} pads
	 * @param {import('#lib/utils/gerberParser.js').GerberTrace[]} traces
	 * @param {import('#lib/utils/gerberParser.js').GerberTrace[]} [outlineTraces]
	 * @param {import('#lib/utils/gerberParser.js').GerberPolygon[]} [polygons]
	 */
	function loadGerberIntoSimulator(name, widthMm, heightMm, pads, traces, outlineTraces = [], polygons = []) {
		const connections = extractGerberTestConnections({ gerberPads: pads, rawGerberTraces: traces });
		loadedGerber = { name, widthMm, heightMm, pads, traces, outlineTraces, polygons, connections };
		gerberReport = [];
		gerberTestProgress = '';

		if (connections.length > 0) {
			const first = connections[0];
			selectedPadAId = first.padA.id;
			selectedPadBId = first.padB.id;
			pad1 = {
				x: Number((first.padA.xMm - widthMm * 0.5).toFixed(2)),
				y: Number((first.padA.yMm - heightMm * 0.5).toFixed(2))
			};
			pad2 = {
				x: Number((first.padB.xMm - widthMm * 0.5).toFixed(2)),
				y: Number((first.padB.yMm - heightMm * 0.5).toFixed(2))
			};
		} else if (pads.length >= 2) {
			selectedPadAId = pads[0].id;
			selectedPadBId = pads[1].id;
			pad1 = {
				x: Number((pads[0].xMm - widthMm * 0.5).toFixed(2)),
				y: Number((pads[0].yMm - heightMm * 0.5).toFixed(2))
			};
			pad2 = {
				x: Number((pads[1].xMm - widthMm * 0.5).toFixed(2)),
				y: Number((pads[1].yMm - heightMm * 0.5).toFixed(2))
			};
		}
		thetaDeg = clampThetaToLimit(0);
		slideMm = 0;
		// Auto-fit full PCB inside the canvas viewport
		const targetScale = Math.min((view.width * 0.84) / widthMm, (view.height * 0.84) / heightMm);
		cadZoom = Math.max(0.1, Math.min(10, Number((targetScale / view.scale).toFixed(2))));
		cadPanX = 0;
		cadPanY = 0;
	}

	function fitPcbToView() {
		const targetScale = Math.min((view.width * 0.84) / activePcbW, (view.height * 0.84) / activePcbH);
		cadZoom = Math.max(0.1, Math.min(10, Number((targetScale / view.scale).toFixed(2))));
		cadPanX = 0;
		cadPanY = 0;
	}

	/** @param {1 | 2} which @param {string} padId */
	function handleSelectGerberPad(which, padId) {
		if (!loadedGerber) return;
		const gp = loadedGerber.pads.find((p) => p.id === padId);
		if (!gp) return;
		const coords = {
			x: Number((gp.xMm - loadedGerber.widthMm * 0.5).toFixed(2)),
			y: Number((gp.yMm - loadedGerber.heightMm * 0.5).toFixed(2))
		};
		if (which === 1) {
			selectedPadAId = padId;
			pad1 = coords;
		} else {
			selectedPadBId = padId;
			pad2 = coords;
		}
	}

	/** @param {Event} e */
	async function handleGerberUpload(e) {
		const target = /** @type {HTMLInputElement} */ (e.currentTarget);
		const file = target.files?.[0];
		if (!file) return;
		const parsed = await parseGerberFileOrZip(file);
		loadGerberIntoSimulator(
			file.name,
			parsed.bounds.widthMm,
			parsed.bounds.heightMm,
			parsed.pads,
			parsed.traces,
			parsed.outlineTraces,
			parsed.polygons
		);
		target.value = '';
	}

	/** @param {string} cacheId */
	function handleSelectCachedGerber(cacheId) {
		const hit = cachedGerbers.find((g) => g.id === cacheId);
		if (!hit) return;
		loadGerberIntoSimulator(
			hit.gerberBundle,
			hit.board.bounds?.widthMm ?? 18,
			hit.board.bounds?.heightMm ?? 18,
			hit.board.gerberPads,
			hit.board.rawGerberTraces ?? [],
			hit.board.outlineTraces ?? [],
			hit.board.polygons ?? []
		);
	}

	function clearLoadedGerber() {
		loadedGerber = null;
		gerberReport = [];
		gerberTestProgress = '';
		pad1 = { x: 0, y: 0 };
		pad2 = { x: 0, y: 0 };
		thetaDeg = clampThetaToLimit(0);
		slideMm = 0;
		cadZoom = 1;
		cadPanX = 0;
		cadPanY = 0;
	}

	/**
	 * Test every Gerber connection one by one using the 4x4 kinematic solver and build a report.
	 */
	async function runAllGerberConnections() {
		if (!loadedGerber || isTestingGerber || animating) return;
		isTestingGerber = true;
		gerberReport = [];

		const halfW = loadedGerber.widthMm * 0.5;
		const halfH = loadedGerber.heightMm * 0.5;
		const conns = loadedGerber.connections.filter(
			(c) => (c.padA.side ?? 'top') === gerberLayerView
		);

		for (let i = 0; i < conns.length; i++) {
			const conn = conns[i];
			gerberTestProgress = `Testing ${i + 1} / ${conns.length}: ${conn.padA.id} ↔ ${conn.padB.id}`;

			pad1 = {
				x: Number((conn.padA.xMm - halfW).toFixed(2)),
				y: Number((conn.padA.yMm - halfH).toFixed(2))
			};
			pad2 = {
				x: Number((conn.padB.xMm - halfW).toFixed(2)),
				y: Number((conn.padB.yMm - halfH).toFixed(2))
			};

			// Wait 1 tick for derived `solutions` to update for the new pad1/pad2
			await sleep(20);
			const reachable = solutions.filter((s) => s.reachable);
			const best = reachable[0] ?? solutions[0];

			if (best && best.reachable && best.locked) {
				await animateToTarget(best.thetaDeg, best.slideMm, `${conn.id}: ${best.nA.label} & ${best.nB.label}`);
				gerberReport = [
					...gerberReport,
					{
						id: conn.id,
						net: conn.net,
						padAId: conn.padA.id,
						padBId: conn.padB.id,
						needles: `${best.nA.label} ↔ ${best.nB.label}`,
						thetaDeg: best.thetaDeg,
						slideMm: best.slideMm,
						maxErr: best.maxErr,
						status: 'WORKED',
						reason: `Aligned within ${best.maxErr} mm (capture ≤ ${captureRadius.toFixed(2)} mm)`
					}
				];
			} else {
				const reason = !best
					? 'No valid needle pair'
					: !best.reachable
						? `Blocked by ${currentLim.label} (needs θ=${best.thetaDeg}°)`
						: `Not able to catch both pads on 4×4 bed (maxErr ${best.maxErr} mm > ${captureRadius.toFixed(2)} mm)`;

				if (best && best.reachable) {
					await animateToTarget(best.thetaDeg, best.slideMm, `${conn.id}: MISS`);
				}

				gerberReport = [
					...gerberReport,
					{
						id: conn.id,
						net: conn.net,
						padAId: conn.padA.id,
						padBId: conn.padB.id,
						needles: best ? `${best.nA.label} / ${best.nB.label}` : '—',
						thetaDeg: best?.thetaDeg ?? 0,
						slideMm: best?.slideMm ?? 0,
						maxErr: best?.maxErr ?? 99,
						status: 'NOT_CAUGHT',
						reason
					}
				];
			}
		}

		gerberTestProgress = `Completed ${conns.length} connection test(s).`;
		isTestingGerber = false;
	}

	function exportGerberReportCsv() {
		if (gerberReport.length === 0) return;
		const header = 'ID,Net,PadA,PadB,Needles,ThetaDeg,SlideMm,MaxErrMm,Status,Reason\n';
		const rows = gerberReport
			.map(
				(r) =>
					`${r.id},${r.net},${r.padAId},${r.padBId},"${r.needles}",${r.thetaDeg},${r.slideMm},${r.maxErr},${r.status},"${r.reason}"`
			)
			.join('\n');
		const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `simulator-gerber-report-${Date.now()}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	let workedCount = $derived(gerberReport.filter((r) => r.status === 'WORKED').length);
	let notCaughtCount = $derived(gerberReport.filter((r) => r.status === 'NOT_CAUGHT').length);
</script>

<svelte:head>
	<title>GridTest — 4×4 Needle Kinematic Simulator</title>
</svelte:head>

<div class="min-h-screen bg-[#F8FAF9] text-[#0F1411]">
	<!-- Header -->
	<header class="sticky top-0 z-30 border-b border-black/15 bg-white/95 backdrop-blur-sm">
		<div class="mx-auto flex max-w-360 flex-col gap-3 px-4 py-3 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
			<div class="flex flex-wrap items-center gap-2.5">
				<a
					href="/"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black bg-white px-3 py-1.5 text-xs font-bold text-black transition hover:bg-black/5"
				>
					<ArrowLeft class="h-3.5 w-3.5" />
					Dashboard
				</a>
				<a
					href="/gerber"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/25 bg-[#F8FAF9] px-3 py-1.5 text-xs font-semibold text-black transition hover:border-black hover:bg-black/5"
				>
					<FileCode2 class="h-3.5 w-3.5 text-[#16A34A]" />
					Gerber Viewer
				</a>
				<a
					href="/3d"
					class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/25 bg-[#F8FAF9] px-3 py-1.5 text-xs font-semibold text-black transition hover:border-black hover:bg-black/5"
				>
					<Box class="h-3.5 w-3.5 text-[#16A34A]" />
					3D CAD
				</a>
				<div>
					<div class="flex flex-wrap items-center gap-2">
						<h1 class="text-base font-bold text-black">
							{needleGridSize}×{needleGridSize} Needle Grid — Rotate-First &amp; 1-Axis Slide CAD
						</h1>
						<span class="rounded border border-[#16A34A]/40 bg-[#DCFCE7] px-2 py-0.5 font-mono text-[10px] font-bold text-[#15803D]">
							2.54 mm PITCH
						</span>
					</div>
					<p class="text-[11px] text-black/60">
						{needleGridSize * needleGridSize}-needle bed • Rotate stage (θ: −90°..+90°) • Slide PCB along X-axis (s)
					</p>
				</div>
			</div>

			<!-- Kinematic Mode Toggle -->
			<div class="inline-flex self-start rounded-xl border border-black/15 bg-[#F8FAF9] p-1 text-xs font-semibold lg:self-auto">
				<button
					type="button"
					onclick={() => !animating && (mode = 'rotatedRail')}
					class="rounded-lg px-3 py-1.5 transition cursor-pointer {mode === 'rotatedRail'
						? 'bg-black text-white'
						: 'text-black/65 hover:text-black'}"
				>
					Rotate Axis First → Slide Along Axis
				</button>
				<button
					type="button"
					onclick={() => !animating && (mode = 'fixedRail')}
					class="rounded-lg px-3 py-1.5 transition cursor-pointer {mode === 'fixedRail'
						? 'bg-black text-white'
						: 'text-black/65 hover:text-black'}"
				>
					Fixed X-Rail + Turntable
				</button>
			</div>
		</div>
	</header>

	<main class="mx-auto max-w-360 px-4 py-5 sm:px-6">
		<div class="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
			<!-- LEFT: 2D CAD Canvas & Custom Pad Controls (7 cols) -->
			<section class="space-y-4 lg:col-span-7">
				<div class="space-y-3 rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div>
							<h2 class="text-sm font-bold text-black">1. Top-Down 2D CAD Viewport &amp; Custom Pad Placement</h2>
							<p class="text-xs text-black/60">
								{#if tool === 'drag'}
									Drag <strong>PAD 1</strong> or <strong>PAD 2</strong> directly on the green FR4 PCB, or select click-to-place mode.
								{:else if tool === 'place1'}
									Click anywhere inside the green FR4 PCB to place <strong>PAD 1</strong>.
								{:else}
									Click anywhere inside the green FR4 PCB to place <strong>PAD 2</strong>.
								{/if}
							</p>
						</div>
						<div class="flex items-center gap-3 font-mono text-[11px]">
							<span class="inline-flex items-center gap-1.5 text-black/70">
								<span class="inline-block h-3 w-3 rounded-full border-2 border-black bg-white"></span>
								Static Needle
							</span>
							<span class="inline-flex items-center gap-1.5 font-semibold text-[#15803D]">
								<span class="inline-block h-3 w-3 rounded-full border border-[#15803D] bg-[#16A34A]"></span>
								Contact Hit
							</span>
						</div>
					</div>

					<!-- Tool & Snap Toolbar -->
					<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-black/15 bg-[#F8FAF9] p-2">
						<div class="flex flex-wrap items-center gap-1">
							<button
								type="button"
								onclick={() => (tool = 'drag')}
								class="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {tool === 'drag'
									? 'border-black bg-black text-white'
									: 'border-black/15 bg-white text-black/70 hover:bg-black/5'}"
							>
								<Hand class="h-3.5 w-3.5" />
								Drag Pads
							</button>
							<button
								type="button"
								onclick={() => (tool = 'place1')}
								class="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {tool === 'place1'
									? 'border-[#16A34A] bg-[#16A34A] text-white'
									: 'border-black/15 bg-white text-black/70 hover:bg-black/5'}"
							>
								<MapPin class="h-3.5 w-3.5" />
								Place PAD 1
							</button>
							<button
								type="button"
								onclick={() => (tool = 'place2')}
								class="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition cursor-pointer {tool === 'place2'
									? 'border-[#16A34A] bg-[#16A34A] text-white'
									: 'border-black/15 bg-white text-black/70 hover:bg-black/5'}"
							>
								<MapPin class="h-3.5 w-3.5" />
								Place PAD 2
							</button>
						</div>

						<div class="flex flex-wrap items-center gap-1.5 text-xs">
							<input
								bind:this={gerberFileInput}
								type="file"
								accept=".zip,.gbr,.gtl,.gbl,.drl,.xln,.pho,.art,.txt"
								onchange={handleGerberUpload}
								class="hidden"
							/>
							<button
								type="button"
								onclick={() => gerberFileInput?.click()}
								class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-black bg-[#16A34A] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#15803D] cursor-pointer"
							>
								<Upload class="h-3.5 w-3.5" />
								Load Gerber
							</button>

							{#if cachedGerbers.length > 0}
								<select
									onchange={(e) => handleSelectCachedGerber(e.currentTarget.value)}
									class="max-w-36 rounded-md border border-black/20 bg-white px-2 py-1 font-mono text-xs font-semibold text-black focus:border-black focus:outline-none"
								>
									<option value="">Cached Gerbers...</option>
									{#each cachedGerbers as cg}
										<option value={cg.id}>{cg.gerberBundle}</option>
									{/each}
								</select>
							{/if}

							{#if loadedGerber}
								<div class="inline-flex shrink-0 rounded-md border border-black/20 bg-white p-0.5 text-[11px] font-bold">
									{#each [
										{ id: 'top', label: 'Top (F.Cu)' },
										{ id: 'bottom', label: 'Bot (B.Cu)' }
									] as lv}
										<button
											type="button"
											onclick={() => {
												gerberLayerView = /** @type {'top' | 'bottom'} */ (lv.id);
												connectedPeerPads = [];
												connectedTrackTraces = [];
												padConnectionMsg = '';
											}}
											class="whitespace-nowrap rounded px-2 py-0.5 transition cursor-pointer {gerberLayerView === lv.id
												? lv.id === 'bottom'
													? 'bg-[#DC2626] text-white'
													: 'bg-[#16A34A] text-white'
												: 'text-black/65 hover:text-black'}"
										>
											{lv.label}
										</button>
									{/each}
								</div>

								<button
									type="button"
									onclick={() => (showGerberCopperFill = !showGerberCopperFill)}
									class="shrink-0 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-semibold transition cursor-pointer {showGerberCopperFill
										? 'border-black bg-black text-white'
										: 'border-black/20 bg-white text-black/70 hover:bg-black/5'}"
								>
									Fill: {showGerberCopperFill ? 'ON' : 'OFF'}
								</button>

								<button
									type="button"
									onclick={clearLoadedGerber}
									class="inline-flex items-center gap-1 rounded-md border border-[#DC2626]/40 bg-[#FEE2E2] px-2 py-1 text-xs font-bold text-[#B91C1C] hover:bg-[#DC2626] hover:text-white cursor-pointer"
									title="Clear loaded Gerber"
								>
									<X class="h-3 w-3" />
								</button>
							{/if}

							<span class="font-medium text-black/60">Needles:</span>
							<div class="inline-flex items-center gap-1 rounded-md border border-black/20 bg-white px-1.5 py-0.5 font-mono text-[11px] font-bold text-black">
								<button
									type="button"
									onclick={() => (needleGridSize = Math.max(2, needleGridSize - 2))}
									class="rounded px-1 hover:bg-black/10 cursor-pointer"
									title="Decrease needle matrix"
								>
									−
								</button>
								<span>{needleGridSize}×{needleGridSize}</span>
								<button
									type="button"
									onclick={() => (needleGridSize = Math.min(32, needleGridSize + 2))}
									class="rounded px-1 hover:bg-black/10 cursor-pointer"
									title="Increase needle matrix up to 32×32 (2.54 mm fixed pitch)"
								>
									+
								</button>
							</div>

							<div class="inline-flex items-center gap-0.5 rounded-md border border-black/20 bg-white px-1 py-0.5 font-mono text-[11px] font-bold text-black">
								<button
									type="button"
									onclick={() => (cadZoom = Math.max(0.1, Number((cadZoom / 1.25).toFixed(2))))}
									class="rounded p-0.5 hover:bg-black/10 cursor-pointer"
									title="Zoom Out (down to 10%)"
								>
									<ZoomOut class="h-3.5 w-3.5" />
								</button>
								<span class="w-11 text-center">{Math.round(cadZoom * 100)}%</span>
								<button
									type="button"
									onclick={() => (cadZoom = Math.min(10, Number((cadZoom * 1.25).toFixed(2))))}
									class="rounded p-0.5 hover:bg-black/10 cursor-pointer"
									title="Zoom In (up to 1000%)"
								>
									<ZoomIn class="h-3.5 w-3.5" />
								</button>
								<button
									type="button"
									onclick={fitPcbToView}
									class="rounded px-1.5 py-0.5 text-[10px] hover:bg-black/10 cursor-pointer"
									title="Fit full PCB in view"
								>
									Fit
								</button>
								<button
									type="button"
									onclick={() => {
										cadZoom = 1;
										cadPanX = 0;
										cadPanY = 0;
									}}
									class="rounded p-0.5 hover:bg-black/10 cursor-pointer"
									title="Reset Zoom & Pan"
								>
									<RotateCcw class="h-3 w-3" />
								</button>
							</div>

							<span class="font-medium text-black/60">Snap:</span>
							<select
								bind:value={snapMm}
								class="rounded-md border border-black/20 bg-white px-2 py-1 font-mono text-xs font-semibold text-black focus:border-black focus:outline-none"
							>
								<option value={0}>Free (0.01 mm)</option>
								<option value={0.25}>0.25 mm</option>
								<option value={1.27}>1.27 mm (Half-Pitch)</option>
							</select>
						</div>
					</div>

					<!-- Canvas Container -->
					<div
						bind:this={containerEl}
						onwheel={(e) => {
							e.preventDefault();
							const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
							cadZoom = Math.min(10, Math.max(0.1, Number((cadZoom * factor).toFixed(2))));
						}}
						class="relative aspect-16/13 w-full overflow-hidden rounded-xl border-2 border-black bg-white shadow-[4px_4px_0px_#0f1411]"
					>
						<canvas
							bind:this={canvasEl}
							onpointerdown={handlePointerDown}
							onpointermove={handlePointerMove}
							onpointerup={handlePointerUp}
							onpointercancel={handlePointerUp}
							class="block h-full w-full touch-none select-none {tool === 'drag' ? 'cursor-grab' : 'cursor-crosshair'}"
						></canvas>
					</div>

					{#if padConnectionMsg}
						<div class="rounded-lg border border-[#16A34A]/40 bg-[#DCFCE7]/60 px-3 py-2 text-xs font-medium text-[#15803D]">
							<div class="font-semibold">{padConnectionMsg}</div>
							{#if connectedPeerPads.length > 1}
								<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
									<span class="font-mono text-[10px] font-bold uppercase text-black/60">Select PAD B:</span>
									{#each connectedPeerPads as peer}
										<button
											type="button"
											onclick={() => handleSelectGerberPad(2, peer.id)}
											class="rounded border px-2 py-0.5 font-mono text-[11px] font-bold transition cursor-pointer {selectedPadBId === peer.id
												? 'border-black bg-black text-white'
												: 'border-[#16A34A] bg-white text-[#15803D] hover:bg-[#DCFCE7]'}"
										>
											{peer.id} ({peer.xMm}, {peer.yMm})
										</button>
									{/each}
								</div>
							{/if}
						</div>
					{/if}
				</div>

				<!-- Custom Pad Coordinates & Presets -->
				<div class="space-y-3 rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div>
							<h3 class="text-sm font-bold text-black">Custom Pad Coordinates (mm relative to O<sub>pcb</sub>)</h3>
							<p class="text-xs text-black/60">
								Center-to-center pad spacing: <span class="font-mono font-bold text-black">{padDistance.toFixed(2)} mm</span>
							</p>
						</div>
						<div class="flex flex-wrap items-center gap-1.5">
							<button
								type="button"
								onclick={() => applyPadPreset('default')}
								class="rounded-md border border-black/20 bg-[#F8FAF9] px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-black/5 cursor-pointer"
							>
								Default Offset Pair
							</button>
							<button
								type="button"
								onclick={() => applyPadPreset('diagonal')}
								class="rounded-md border border-black/20 bg-[#F8FAF9] px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-black/5 cursor-pointer"
							>
								Diagonal 7.62 mm
							</button>
							<button
								type="button"
								onclick={() => applyPadPreset('offgrid')}
								class="rounded-md border border-black/20 bg-[#F8FAF9] px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-black/5 cursor-pointer"
							>
								Off-Grid Custom
							</button>
						</div>
					</div>

					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div class="space-y-2 rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
							<div class="flex items-center justify-between gap-2">
								<span class="rounded border border-black bg-black px-2 py-0.5 font-mono text-xs font-bold text-white">PAD A</span>
								<div class="flex items-center gap-2 font-mono text-xs">
									<label class="flex items-center gap-1 text-black/70">
										X:
										<input
											type="number"
											step="0.1"
											value={pad1.x}
											onchange={(e) => (pad1 = { ...pad1, x: clampPadCoord(parseFloat(e.currentTarget.value) || 0) })}
											class="w-16 rounded border border-black/25 bg-white px-1.5 py-1 font-semibold text-black"
										/>
									</label>
									<label class="flex items-center gap-1 text-black/70">
										Y:
										<input
											type="number"
											step="0.1"
											value={pad1.y}
											onchange={(e) => (pad1 = { ...pad1, y: clampPadCoord(parseFloat(e.currentTarget.value) || 0) })}
											class="w-16 rounded border border-black/25 bg-white px-1.5 py-1 font-semibold text-black"
										/>
									</label>
								</div>
							</div>
							{#if loadedGerber}
								<select
									value={selectedPadAId}
									onchange={(e) => handleSelectGerberPad(1, e.currentTarget.value)}
									class="w-full rounded border border-black/20 bg-white px-2 py-1 font-mono text-[11px] font-semibold text-black focus:border-black focus:outline-none"
								>
									<option value="">Select PAD A from Gerber...</option>
									{#each visibleGerberPads.slice(0, 200) as gp}
										<option value={gp.id}>{gp.id} ({gp.side ?? 'top'} • {gp.xMm}, {gp.yMm} mm)</option>
									{/each}
								</select>
							{/if}
						</div>

						<div class="space-y-2 rounded-lg border border-black/15 bg-[#F8FAF9] p-2.5">
							<div class="flex items-center justify-between gap-2">
								<span class="rounded border border-black bg-black px-2 py-0.5 font-mono text-xs font-bold text-white">PAD B</span>
								<div class="flex items-center gap-2 font-mono text-xs">
									<label class="flex items-center gap-1 text-black/70">
										X:
										<input
											type="number"
											step="0.1"
											value={pad2.x}
											onchange={(e) => (pad2 = { ...pad2, x: clampPadCoord(parseFloat(e.currentTarget.value) || 0) })}
											class="w-16 rounded border border-black/25 bg-white px-1.5 py-1 font-semibold text-black"
										/>
									</label>
									<label class="flex items-center gap-1 text-black/70">
										Y:
										<input
											type="number"
											step="0.1"
											value={pad2.y}
											onchange={(e) => (pad2 = { ...pad2, y: clampPadCoord(parseFloat(e.currentTarget.value) || 0) })}
											class="w-16 rounded border border-black/25 bg-white px-1.5 py-1 font-semibold text-black"
										/>
									</label>
								</div>
							</div>
							{#if loadedGerber}
								<select
									value={selectedPadBId}
									onchange={(e) => handleSelectGerberPad(2, e.currentTarget.value)}
									class="w-full rounded border border-black/20 bg-white px-2 py-1 font-mono text-[11px] font-semibold text-black focus:border-black focus:outline-none"
								>
									<option value="">Select PAD B from Gerber...</option>
									{#each visibleGerberPads.slice(0, 200) as gp}
										<option value={gp.id}>{gp.id} ({gp.side ?? 'top'} • {gp.xMm}, {gp.yMm} mm)</option>
									{/each}
								</select>
							{/if}
						</div>
					</div>

					<!-- Pad Radius Slider -->
					<div class="flex flex-col justify-between gap-2 rounded-lg border border-black/15 bg-[#F8FAF9] px-3.5 py-2.5 sm:flex-row sm:items-center">
						<div class="flex items-center gap-2">
							<label for="simPadRadius" class="text-xs font-bold text-black">Pad Copper Radius:</label>
							<span class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-xs font-bold text-[#15803D]">
								{padRadius.toFixed(2)} mm
							</span>
						</div>
						<div class="flex max-w-xs flex-1 items-center gap-2">
							<span class="font-mono text-[11px] text-black/55">0.50</span>
							<input
								id="simPadRadius"
								type="range"
								min="0.50"
								max="1.20"
								step="0.05"
								bind:value={padRadius}
								class="w-full cursor-pointer accent-[#16A34A]"
							/>
							<span class="font-mono text-[11px] text-black/55">1.20</span>
						</div>
						<span class="font-mono text-[11px] text-black/60">Capture ≤ {captureRadius.toFixed(2)} mm</span>
					</div>
				</div>
			</section>

			<!-- RIGHT: Kinematic Stage, Auto-Align & Continuity (5 cols) -->
			<section class="space-y-4 lg:col-span-5">
				<div class="space-y-4 rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<div class="flex items-center justify-between">
						<h2 class="text-sm font-bold text-black">2. Stage Rotation (180° Limit) &amp; 1-Axis Slide</h2>
						<button
							type="button"
							onclick={resetHome}
							class="inline-flex items-center gap-1 rounded-md border border-black/20 bg-[#F8FAF9] px-2.5 py-1 text-xs font-semibold text-black hover:bg-black/5 cursor-pointer"
						>
							<RotateCcw class="h-3 w-3" />
							Reset Home
						</button>
					</div>

					<!-- Rotation Limit Selector -->
					<div class="space-y-1.5">
						<div class="flex items-center justify-between">
							<span class="text-[11px] font-bold uppercase tracking-wider text-black/55">Rotation Range Limit</span>
							<span class="font-mono text-[11px] font-semibold text-[#15803D]">{currentLim.label}</span>
						</div>
						<div class="grid grid-cols-3 gap-1 rounded-lg border border-black/15 bg-[#F8FAF9] p-1 text-[11px]">
							{#each [
								{ id: 'full360', label: 'Full 360°' },
								{ id: 'limit180Center', label: '±90° Servo' },
								{ id: 'limit180Pos', label: '0..180° Servo' }
							] as limOpt}
								<button
									type="button"
									onclick={() => setRotationLimit(/** @type {'full360' | 'limit180Center' | 'limit180Pos'} */ (limOpt.id))}
									class="rounded-md px-2 py-1.5 font-semibold transition cursor-pointer {rotLimit === limOpt.id
										? 'bg-black text-white'
										: 'text-black/65 hover:text-black'}"
								>
									{limOpt.label}
								</button>
							{/each}
						</div>
					</div>

					<!-- Step 1: Rotation -->
					<div class="space-y-2 rounded-lg border border-[#16A34A]/35 bg-[#DCFCE7]/35 p-3">
						<div class="flex items-center justify-between">
							<label for="simTheta" class="flex items-center gap-1.5 text-xs font-bold text-black">
								<span class="flex h-5 w-5 items-center justify-center rounded-full bg-[#16A34A] font-mono text-[11px] text-white">1</span>
								Rotate Needle Grid (θ: −90°..+90°)
							</label>
							<div class="flex items-center gap-1">
								<input
									id="simThetaInput"
									type="number"
									step="0.5"
									min={currentLim.min}
									max={currentLim.max}
									value={thetaDeg}
									onchange={(e) => !animating && (thetaDeg = clampThetaToLimit(parseFloat(e.currentTarget.value) || 0))}
									class="w-18 rounded border border-black/25 bg-white px-2 py-0.5 text-right font-mono text-xs font-bold text-[#15803D]"
								/>
								<span class="font-mono text-xs font-bold text-black">°</span>
							</div>
						</div>
						<input
							id="simTheta"
							type="range"
							min={currentLim.min}
							max={currentLim.max}
							step="0.1"
							bind:value={thetaDeg}
							disabled={animating}
							class="w-full cursor-pointer accent-[#16A34A]"
						/>
						<div class="flex items-center justify-between gap-2">
							<div class="flex items-center gap-1">
								<button
									type="button"
									onclick={() => !animating && (thetaDeg = clampThetaToLimit(thetaDeg - 5))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									-5°
								</button>
								<button
									type="button"
									onclick={() => !animating && (thetaDeg = clampThetaToLimit(thetaDeg - 0.5))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									-0.5°
								</button>
							</div>
							<span class="font-mono text-[10px] font-bold {hardStopActive ? 'text-[#DC2626]' : 'text-black/55'}">
								{hardStopMsg}
							</span>
							<div class="flex items-center gap-1">
								<button
									type="button"
									onclick={() => !animating && (thetaDeg = clampThetaToLimit(thetaDeg + 0.5))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									+0.5°
								</button>
								<button
									type="button"
									onclick={() => !animating && (thetaDeg = clampThetaToLimit(thetaDeg + 5))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									+5°
								</button>
							</div>
						</div>
					</div>

					<!-- Step 2: Slide -->
					<div class="space-y-2 rounded-lg border border-black/15 bg-[#F8FAF9] p-3">
						<div class="flex items-center justify-between">
							<label for="simSlide" class="flex items-center gap-1.5 text-xs font-bold text-black">
								<span class="flex h-5 w-5 items-center justify-center rounded-full bg-black font-mono text-[11px] text-white">2</span>
								Slide PCB Left / Right (s)
							</label>
							<span class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-xs font-bold text-black">
								{slideMm.toFixed(2)} mm
							</span>
						</div>
						<input
							id="simSlide"
							type="range"
							min={-dynamicSlideLimit}
							max={dynamicSlideLimit}
							step="0.05"
							bind:value={slideMm}
							disabled={animating}
							class="w-full cursor-pointer accent-black"
						/>
						<div class="flex items-center justify-between gap-2">
							<div class="flex items-center gap-1">
								<button
									type="button"
									onclick={() => !animating && (slideMm = Math.max(-dynamicSlideLimit, Number((slideMm - 1).toFixed(2))))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									-1.0
								</button>
								<button
									type="button"
									onclick={() => !animating && (slideMm = Math.max(-dynamicSlideLimit, Number((slideMm - 0.1).toFixed(2))))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									-0.1
								</button>
							</div>
							<span class="font-mono text-[11px] text-black/65">
								O_pcb: ({currentPose.cx.toFixed(2)}, {currentPose.cy.toFixed(2)})
							</span>
							<div class="flex items-center gap-1">
								<button
									type="button"
									onclick={() => !animating && (slideMm = Math.min(dynamicSlideLimit, Number((slideMm + 0.1).toFixed(2))))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									+0.1
								</button>
								<button
									type="button"
									onclick={() => !animating && (slideMm = Math.min(dynamicSlideLimit, Number((slideMm + 1).toFixed(2))))}
									class="rounded border border-black/20 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold hover:bg-black/5 cursor-pointer"
								>
									+1.0
								</button>
							</div>
						</div>
					</div>

					<!-- Auto-Align & 2-Pass Probe -->
					<div class="space-y-2">
						<button
							type="button"
							disabled={animating}
							onclick={triggerAutoAlign}
							class="flex w-full items-center justify-center gap-2 rounded-lg border border-black bg-[#16A34A] px-4 py-2.5 text-xs font-bold text-white shadow-[2px_2px_0px_#0f1411] transition hover:bg-[#15803D] disabled:opacity-60 cursor-pointer"
						>
							<Check class="h-4 w-4" />
							Auto-Align (Step 1: Rotate → Step 2: Slide)
						</button>

						<button
							type="button"
							disabled={animating}
							onclick={triggerTwoPassProbe}
							class="flex w-full items-center justify-center gap-2 rounded-lg border border-black bg-black px-4 py-2.5 text-xs font-bold text-white transition hover:bg-black/85 disabled:opacity-60 cursor-pointer"
						>
							<RotateCw class="h-3.5 w-3.5 text-[#16A34A]" />
							2-Pass Sequential Probe (PAD 1 → PAD 2)
						</button>
					</div>

					{#if twoPassVisible}
						<div class="space-y-1 rounded-lg border border-black/20 bg-[#F8FAF9] p-3 font-mono text-[11px] text-black">
							<div class="flex items-center justify-between font-bold">
								<span>2-PASS SEQUENTIAL PROBE LOG</span>
								<span
									class="rounded px-1.5 py-0.5 text-[10px] text-white {twoPassDone
										? 'bg-[#16A34A]'
										: 'bg-black'}"
								>
									{twoPassStatus}
								</span>
							</div>
							<div>{twoPassPass1Log}</div>
							<div>{twoPassPass2Log}</div>
						</div>
					{/if}

					<!-- Candidate 2-Needle Alignments -->
					<div>
						<div class="mb-1.5 flex items-center justify-between">
							<span class="text-[11px] font-bold uppercase tracking-wider text-black/55">
								Candidate 2-Needle Alignments (240 Pairs)
							</span>
							<span class="font-mono text-[11px] text-black/65">
								{lockedCount} locked / {reachableCount} reachable
							</span>
						</div>
						<div class="grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2">
							{#each displaySolutions as sol}
								{#if sol.reachable}
									<button
										type="button"
										onclick={() => animateToTarget(sol.thetaDeg, sol.slideMm, `${sol.nA.label} & ${sol.nB.label}`)}
										class="rounded-lg border p-2 text-left transition cursor-pointer {sol.locked
											? 'border-[#16A34A]/50 bg-[#DCFCE7]/50 hover:bg-[#DCFCE7]'
											: 'border-black/15 bg-[#F8FAF9] hover:border-black'}"
									>
										<div class="flex items-center justify-between font-mono text-[11px] font-bold text-black">
											<span>{sol.nA.label} &amp; {sol.nB.label}</span>
											<span
												class="rounded px-1.5 py-0.5 text-[9px] {sol.locked
													? 'bg-[#16A34A] text-white'
													: 'bg-black/10 text-black'}"
											>
												{sol.locked ? 'LOCKED' : 'CLOSEST'}
											</span>
										</div>
										<div class="mt-0.5 font-mono text-[10px] text-black/65">
											θ={sol.thetaDeg}°, s={sol.slideMm}mm (err {sol.maxErr}mm)
										</div>
									</button>
								{:else}
									<div class="rounded-lg border border-[#DC2626]/30 bg-[#FEE2E2]/45 p-2 opacity-75">
										<div class="flex items-center justify-between font-mono text-[11px] font-bold text-black/60">
											<span>{sol.nA.label} &amp; {sol.nB.label}</span>
											<span class="rounded bg-[#DC2626] px-1.5 py-0.5 text-[9px] text-white">BLOCKED 180°</span>
										</div>
										<div class="mt-0.5 font-mono text-[10px] text-[#B91C1C]">
											Needs θ={sol.thetaDeg}°, s={sol.slideMm}mm
										</div>
									</div>
								{/if}
							{/each}
						</div>
					</div>
				</div>

				<!-- CARD 2: Live Electrical Continuity -->
				<div class="space-y-3 rounded-xl border border-black/20 bg-white p-4 shadow-sm">
					<div class="flex items-center justify-between">
						<h2 class="text-sm font-bold text-black">3. Live Electrical Continuity Readout</h2>
						<span class="font-mono text-[11px] text-black/60">470 Ω + 45 kΩ Pull-Up</span>
					</div>

					{#if hit1.hit && hit2.hit && hit1.needle.id !== hit2.needle.id}
						<div class="rounded-xl border border-[#16A34A] bg-[#DCFCE7] p-3.5 text-[#15803D]">
							<div class="flex items-center justify-between">
								<span class="text-[11px] font-bold uppercase tracking-wider">Trace Continuity Status</span>
								<span class="rounded bg-[#16A34A] px-2 py-0.5 font-mono text-[11px] font-bold text-white">2 / 2 PADS HIT</span>
							</div>
							<div class="mt-1 flex items-baseline justify-between gap-2">
								<span class="text-sm font-bold text-black">CONTINUITY PASS (CONNECTED)</span>
								<span class="rounded bg-[#16A34A] px-2 py-0.5 font-mono text-xs font-bold text-white">V_sense: 0.07 V (LOW)</span>
							</div>
							<p class="mt-1 text-xs">
								Closed loop between {hit1.needle.label} ({hit1.needle.rc}) and {hit2.needle.label} ({hit2.needle.rc}).
							</p>
						</div>
					{:else}
						<div class="rounded-xl border border-[#DC2626]/40 bg-[#FEE2E2]/55 p-3.5 text-[#B91C1C]">
							<div class="flex items-center justify-between">
								<span class="text-[11px] font-bold uppercase tracking-wider">Trace Continuity Status</span>
								<span class="rounded bg-[#DC2626] px-2 py-0.5 font-mono text-[11px] font-bold text-white">
									{(hit1.hit ? 1 : 0) + (hit2.hit ? 1 : 0)} / 2 PADS HIT
								</span>
							</div>
							<div class="mt-1 flex items-baseline justify-between gap-2">
								<span class="text-sm font-bold text-black">
									{hit1.hit || hit2.hit ? 'OPEN / PARTIAL CONTACT' : 'NO CONTACT (FLOATING)'}
								</span>
								<span class="rounded border border-[#DC2626]/40 bg-white px-2 py-0.5 font-mono text-xs font-bold text-[#B91C1C]">
									V_sense: 3.30 V (HIGH)
								</span>
							</div>
						</div>
					{/if}

					<div class="grid grid-cols-2 gap-2.5 text-xs">
						<div class="rounded-lg border p-2.5 {hit1.hit ? 'border-[#16A34A]/50 bg-[#DCFCE7]/50' : 'border-black/15 bg-[#F8FAF9]'}">
							<div class="flex items-center justify-between font-mono font-bold text-black">
								<span>PAD 1</span>
								<span class={hit1.hit ? 'text-[#15803D]' : 'text-[#DC2626]'}>{hit1.hit ? 'HIT' : 'MISS'}</span>
							</div>
							<div class="mt-1 font-mono text-sm font-bold text-black">
								{hit1.hit ? `${hit1.needle.label} (${hit1.needle.rc})` : `Near: ${hit1.needle.label}`}
							</div>
							<div class="font-mono text-[11px] text-black/60">Dist: {hit1.dist.toFixed(2)} mm</div>
						</div>

						<div class="rounded-lg border p-2.5 {hit2.hit ? 'border-[#16A34A]/50 bg-[#DCFCE7]/50' : 'border-black/15 bg-[#F8FAF9]'}">
							<div class="flex items-center justify-between font-mono font-bold text-black">
								<span>PAD 2</span>
								<span class={hit2.hit ? 'text-[#15803D]' : 'text-[#DC2626]'}>{hit2.hit ? 'HIT' : 'MISS'}</span>
							</div>
							<div class="mt-1 font-mono text-sm font-bold text-black">
								{hit2.hit ? `${hit2.needle.label} (${hit2.needle.rc})` : `Near: ${hit2.needle.label}`}
							</div>
							<div class="font-mono text-[11px] text-black/60">Dist: {hit2.dist.toFixed(2)} mm</div>
						</div>
					</div>

					<div class="space-y-1 rounded-lg bg-black p-3 font-mono text-[11px] text-white">
						<div class="text-white/60">Kinematic Transform: World = O_pcb + R(θ)·P_local</div>
						<div>O_pcb = ({currentPose.cx.toFixed(2)}, {currentPose.cy.toFixed(2)}) mm | Rail = {((currentPose.railAngleRad * 180) / Math.PI).toFixed(1)}°</div>
						<div class="text-[#DCFCE7]">
							P1_w=({currentPose.p1World.x.toFixed(2)}, {currentPose.p1World.y.toFixed(2)}) | P2_w=({currentPose.p2World.x.toFixed(2)}, {currentPose.p2World.y.toFixed(2)})
						</div>
					</div>
				</div>

				<!-- CARD 3: Gerber Connection-by-Connection Test & Report -->
				{#if loadedGerber}
					<div class="space-y-3 rounded-xl border border-black/20 bg-white p-4 shadow-sm">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div>
								<h2 class="text-sm font-bold text-black">4. Gerber Connection Test &amp; Report</h2>
								<p class="text-xs text-black/60">
									{loadedGerber.connections.length} track connection(s) extracted from <span class="font-mono font-semibold text-black">{loadedGerber.name}</span>
								</p>
							</div>
							<div class="flex items-center gap-1.5">
								{#if gerberReport.length > 0}
									<button
										type="button"
										onclick={exportGerberReportCsv}
										class="inline-flex items-center gap-1 rounded-md border border-black bg-white px-2.5 py-1.5 text-[11px] font-bold text-black hover:bg-black/5 cursor-pointer"
									>
										<Download class="h-3.5 w-3.5" />
										Export CSV
									</button>
								{/if}
								<button
									type="button"
									disabled={isTestingGerber || animating || loadedGerber.connections.length === 0}
									onclick={runAllGerberConnections}
									class="inline-flex items-center gap-1.5 rounded-md border border-black bg-[#16A34A] px-3 py-1.5 text-xs font-bold text-white shadow-[2px_2px_0px_#0f1411] hover:bg-[#15803D] disabled:opacity-50 cursor-pointer"
								>
									<Play class="h-3.5 w-3.5 fill-current" />
									{isTestingGerber ? 'Testing...' : 'Test All One-by-One'}
								</button>
							</div>
						</div>

						{#if gerberTestProgress}
							<div class="rounded-lg border border-black/15 bg-[#F8FAF9] px-3 py-2 font-mono text-[11px] font-semibold text-black">
								{gerberTestProgress}
							</div>
						{/if}

						{#if gerberReport.length > 0}
							<div class="grid grid-cols-3 gap-2 text-center font-mono text-xs">
								<div class="rounded-lg border border-black/15 bg-[#F8FAF9] p-2">
									<div class="text-[10px] text-black/60">TESTED</div>
									<div class="text-base font-bold text-black">{gerberReport.length}</div>
								</div>
								<div class="rounded-lg border border-[#16A34A]/40 bg-[#DCFCE7] p-2">
									<div class="text-[10px] text-[#15803D]">WORKED</div>
									<div class="text-base font-bold text-[#15803D]">{workedCount}</div>
								</div>
								<div class="rounded-lg border border-[#DC2626]/40 bg-[#FEE2E2] p-2">
									<div class="text-[10px] text-[#B91C1C]">NOT CAUGHT</div>
									<div class="text-base font-bold text-[#DC2626]">{notCaughtCount}</div>
								</div>
							</div>

							<div class="max-h-60 divide-y divide-black/10 overflow-y-auto rounded-lg border border-black/15">
								{#each gerberReport as row}
									<div class="px-3 py-2 text-xs">
										<div class="flex items-center justify-between gap-2">
											<span class="font-mono font-bold text-black">
												{row.id}: {row.padAId} ↔ {row.padBId}
											</span>
											<span
												class="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold {row.status === 'WORKED'
													? 'bg-[#16A34A] text-white'
													: 'bg-[#DC2626] text-white'}"
											>
												{row.status === 'WORKED' ? 'WORKED' : 'NOT CAUGHT'}
											</span>
										</div>
										<div class="mt-0.5 font-mono text-[10px] text-black/65">
											Needles: {row.needles} • θ={row.thetaDeg}° • s={row.slideMm}mm
										</div>
										<div class="mt-0.5 text-[11px] {row.status === 'WORKED' ? 'text-[#15803D]' : 'text-[#B91C1C]'}">
											{row.reason}
										</div>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</section>
		</div>
	</main>
</div>
