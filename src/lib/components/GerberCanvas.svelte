<script>
	/**
	 * GPU-accelerated 2D Canvas Gerber renderer with Top/Bottom layer separation,
	 * %LPD/%LPC (destination-out) thermal-relief compositing, and true G02/G03 arcs.
	 *
	 * @type {{
	 *   board: import('#lib/data/gridtest.js').BoardPreset & {
	 *     rawGerberTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
	 *     outlineTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
	 *     polygons?: import('#lib/utils/gerberParser.js').GerberPolygon[],
	 *     bounds?: { widthMm: number, heightMm: number }
	 *   },
	 *   gridSize?: number,
	 *   layerView?: 'both' | 'top' | 'bottom',
	 *   showPads: boolean,
	 *   showCopper: boolean,
	 *   showCopperFill?: boolean,
	 *   showDrills: boolean,
	 *   showGridPins: boolean,
	 *   showTrackFlow?: boolean,
	 *   zoom: number,
	 *   panX?: number,
	 *   panY?: number,
	 *   selectedPad: import('#lib/utils/gerberParser.js').GerberPad | null,
	 *   connectivity?: {
	 *     connectedPadIds: Set<string>,
	 *     connectedRawTraces: import('#lib/utils/gerberParser.js').GerberTrace[],
	 *     connectedDemoTraces: { net: string, from: number, to: number, broken?: boolean }[]
	 *   },
	 *   onSelectPad: (pad: import('#lib/utils/gerberParser.js').GerberPad | null) => void
	 * }}
	 */
	let {
		board,
		gridSize = 8,
		layerView = 'both',
		showPads,
		showCopper,
		showCopperFill = true,
		showDrills,
		showGridPins,
		showTrackFlow = true,
		zoom,
		panX = $bindable(0),
		panY = $bindable(0),
		selectedPad,
		connectivity = { connectedPadIds: new Set(), connectedRawTraces: [], connectedDemoTraces: [] },
		onSelectPad
	} = $props();

	/** @type {HTMLCanvasElement | null} */
	let canvasEl = $state(null);
	/** @type {HTMLCanvasElement | null} */
	let offscreenEl = null;

	let isDragging = $state(false);
	let dragStartX = 0;
	let dragStartY = 0;
	let dragMoved = false;
	let flowOffset = 0;

	const LOGICAL_SIZE = 520;

	let matrixSpanMm = $derived(0.11 + (gridSize - 1) * 2.54 + 0.11);
	let boardW = $derived(Math.max(board.bounds?.widthMm ?? 18, 1));
	let boardH = $derived(Math.max(board.bounds?.heightMm ?? 18, 1));
	let boardSpanMm = $derived(Math.max(boardW, boardH, showGridPins ? matrixSpanMm : 0, 1));

	function getTransform() {
		const pad = 38;
		const drawArea = LOGICAL_SIZE - pad * 2;
		const scale = (drawArea / boardSpanMm) * zoom;
		const offsetX = pad + ((boardSpanMm - boardW) / 2) * (drawArea / boardSpanMm);
		const offsetY = pad + ((boardSpanMm - boardH) / 2) * (drawArea / boardSpanMm);
		return {
			scale,
			tx: offsetX * zoom + panX + (LOGICAL_SIZE * (1 - zoom)) / 2,
			ty: offsetY * zoom + panY + (LOGICAL_SIZE * (1 - zoom)) / 2
		};
	}

	/** @param {number} pinNumber */
	function pinToMm(pinNumber) {
		const idx = pinNumber - 1;
		const row = Math.floor(idx / gridSize);
		const col = idx % gridSize;
		return {
			xMm: 0.11 + col * 2.54,
			yMm: 0.11 + row * 2.54
		};
	}

	/**
	 * Append a Gerber line or G02/G03 circular arc to the current path.
	 * @param {CanvasRenderingContext2D} ctx
	 * @param {(mm: number) => number} toX
	 * @param {(mm: number) => number} toY
	 * @param {number} scale
	 * @param {import('#lib/utils/gerberParser.js').GerberTrace} rt
	 */
	function traceSegment(ctx, toX, toY, scale, rt) {
		const x1 = toX(rt.x1Mm);
		const y1 = toY(rt.y1Mm);
		const x2 = toX(rt.x2Mm);
		const y2 = toY(rt.y2Mm);

		if (!rt.arcDir || rt.arcDir === 'line' || (rt.iMm === 0 && rt.jMm === 0)) {
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			return;
		}

		const cx = x1 + (rt.iMm ?? 0) * scale;
		const cy = y1 + (rt.jMm ?? 0) * scale;
		const r = Math.hypot(x1 - cx, y1 - cy);
		if (r < 0.5) {
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			return;
		}

		const startAngle = Math.atan2(y1 - cy, x1 - cx);
		const endAngle = Math.atan2(y2 - cy, x2 - cx);
		// In SVG/Canvas (Y down), Gerber CW (G02) is clockwise (anticlockwise=false), CCW (G03) is anticlockwise=true
		const anticlockwise = rt.arcDir === 'ccw';
		ctx.moveTo(x1, y1);
		ctx.arc(cx, cy, r, startAngle, endAngle, anticlockwise);
	}

	/**
	 * Render a single copper side ('top' or 'bottom') onto offscreen canvas with %LPD/%LPC compositing.
	 * @param {'top' | 'bottom'} side
	 * @param {string} color
	 * @param {number} dpr
	 * @param {number} scale
	 * @param {(mm: number) => number} toX
	 * @param {(mm: number) => number} toY
	 */
	function renderCopperSide(side, color, dpr, scale, toX, toY) {
		if (!offscreenEl) {
			offscreenEl = document.createElement('canvas');
		}
		const targetW = Math.round(LOGICAL_SIZE * dpr);
		const targetH = Math.round(LOGICAL_SIZE * dpr);
		if (offscreenEl.width !== targetW || offscreenEl.height !== targetH) {
			offscreenEl.width = targetW;
			offscreenEl.height = targetH;
		}
		const octx = offscreenEl.getContext('2d');
		if (!octx) return null;

		octx.save();
		octx.setTransform(1, 0, 0, 1, 0, 0);
		octx.clearRect(0, 0, targetW, targetH);
		octx.scale(dpr, dpr);

		// Draw dark polygons (copper pours) and clear polygons (thermal cutouts)
		if (showCopperFill) {
			const sidePolys = (board.polygons ?? []).filter((p) => (p.side ?? 'top') === side);
			for (const poly of sidePolys) {
				if (poly.points.length < 3) continue;
				octx.globalCompositeOperation = poly.polarity === 'clear' ? 'destination-out' : 'source-over';
				octx.fillStyle = color;
				octx.beginPath();
				octx.moveTo(toX(poly.points[0].xMm), toY(poly.points[0].yMm));
				for (let i = 1; i < poly.points.length; i++) {
					octx.lineTo(toX(poly.points[i].xMm), toY(poly.points[i].yMm));
				}
				octx.closePath();
				octx.fill();
			}
		}

		// Draw dark & clear traces (lines & true arcs)
		const sideTraces = (board.rawGerberTraces ?? []).filter((t) => (t.side ?? 'top') === side);
		octx.lineCap = 'round';
		octx.lineJoin = 'round';
		for (const rt of sideTraces) {
			octx.globalCompositeOperation = rt.polarity === 'clear' ? 'destination-out' : 'source-over';
			octx.strokeStyle = color;
			octx.lineWidth = Math.max(1, rt.widthMm * scale);
			octx.beginPath();
			traceSegment(octx, toX, toY, scale, rt);
			octx.stroke();
		}

		octx.restore();
		return offscreenEl;
	}

	function draw() {
		if (!canvasEl) return;
		const ctx = canvasEl.getContext('2d', { alpha: false });
		if (!ctx) return;

		const dpr = window.devicePixelRatio || 1;
		const targetW = Math.round(LOGICAL_SIZE * dpr);
		const targetH = Math.round(LOGICAL_SIZE * dpr);
		if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
			canvasEl.width = targetW;
			canvasEl.height = targetH;
		}

		ctx.save();
		ctx.scale(dpr, dpr);

		// Crisp white background
		ctx.fillStyle = '#FFFFFF';
		ctx.fillRect(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);

		const { scale, tx, ty } = getTransform();
		const toX = (/** @type {number} */ mm) => tx + mm * scale;
		const toY = (/** @type {number} */ mm) => ty + mm * scale;

		// Subtle 2.54 mm reference grid
		ctx.strokeStyle = 'rgba(15, 20, 20, 0.06)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		for (let i = 0; i < gridSize; i++) {
			const gMm = 0.11 + i * 2.54;
			const gx = toX(gMm);
			const gy = toY(gMm);
			ctx.moveTo(gx, 16);
			ctx.lineTo(gx, LOGICAL_SIZE - 16);
			ctx.moveTo(16, gy);
			ctx.lineTo(LOGICAL_SIZE - 16, gy);
		}
		ctx.stroke();

		// 1. FIRST RENDER: PCB Substrate & Edge.Cuts Outline
		const bx = toX(0);
		const by = toY(0);
		const bw = boardW * scale;
		const bh = boardH * scale;

		ctx.fillStyle = 'rgba(220, 252, 231, 0.35)';
		ctx.fillRect(bx, by, bw, bh);

		if (board.outlineTraces?.length) {
			ctx.strokeStyle = '#0F1411';
			ctx.lineWidth = 2;
			ctx.lineCap = 'round';
			ctx.beginPath();
			for (const ot of board.outlineTraces) {
				traceSegment(ctx, toX, toY, scale, ot);
			}
			ctx.stroke();
		} else {
			ctx.strokeStyle = '#0F1411';
			ctx.lineWidth = 1.6;
			ctx.strokeRect(bx, by, bw, bh);
		}

		// Copper Layers (Bottom first in Red, then Top in Green) with proper %LPC destination-out compositing
		if (showCopper) {
			if (layerView === 'both' || layerView === 'bottom') {
				const botCanvas = renderCopperSide('bottom', 'rgba(220, 38, 38, 0.65)', dpr, scale, toX, toY);
				if (botCanvas) {
					ctx.drawImage(botCanvas, 0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
				}
			}

			if (layerView === 'both' || layerView === 'top') {
				const topCanvas = renderCopperSide('top', 'rgba(22, 163, 74, 0.72)', dpr, scale, toX, toY);
				if (topCanvas) {
					ctx.drawImage(topCanvas, 0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
				}
			}

			// Demo board traces
			if (board.traces?.length) {
				ctx.lineCap = 'round';
				for (const tr of board.traces) {
					const a = pinToMm(tr.from);
					const b = pinToMm(tr.to);
					ctx.strokeStyle = tr.broken ? '#DC2626' : 'rgba(22, 163, 74, 0.75)';
					ctx.lineWidth = tr.broken ? 3.5 : 3;
					ctx.setLineDash(tr.broken ? [6, 4] : []);
					ctx.beginPath();
					ctx.moveTo(toX(a.xMm), toY(a.yMm));
					ctx.lineTo(toX(b.xMm), toY(b.yMm));
					ctx.stroke();
				}
				ctx.setLineDash([]);
			}
		}

		// 1.5 FLOWING DOTTED TRACK PATHS (When a pad is selected)
		if (showTrackFlow) {
			const hasSelectedTrace =
				connectivity.connectedRawTraces.length > 0 || connectivity.connectedDemoTraces.length > 0;

			const demoFlowList = hasSelectedTrace
				? connectivity.connectedDemoTraces
				: (board.traces ?? []).filter((t) => !t.broken);
			const rawFlowList = hasSelectedTrace ? connectivity.connectedRawTraces : [];

			if (demoFlowList.length > 0 || rawFlowList.length > 0) {
				ctx.save();
				ctx.lineCap = 'round';

				if (hasSelectedTrace) {
					ctx.strokeStyle = 'rgba(22, 163, 74, 0.3)';
					ctx.lineWidth = 6.5;
					ctx.beginPath();
					for (const tr of demoFlowList) {
						const a = pinToMm(tr.from);
						const b = pinToMm(tr.to);
						ctx.moveTo(toX(a.xMm), toY(a.yMm));
						ctx.lineTo(toX(b.xMm), toY(b.yMm));
					}
					for (const rt of rawFlowList) {
						traceSegment(ctx, toX, toY, scale, rt);
					}
					ctx.stroke();
				}

				ctx.strokeStyle = hasSelectedTrace ? '#0F1411' : 'rgba(255, 255, 255, 0.85)';
				ctx.lineWidth = hasSelectedTrace ? 2.4 : 1.4;
				ctx.setLineDash([4, 7]);
				ctx.lineDashOffset = -flowOffset;
				ctx.beginPath();
				for (const tr of demoFlowList) {
					const a = pinToMm(tr.from);
					const b = pinToMm(tr.to);
					ctx.moveTo(toX(a.xMm), toY(a.yMm));
					ctx.lineTo(toX(b.xMm), toY(b.yMm));
				}
				for (const rt of rawFlowList) {
					traceSegment(ctx, toX, toY, scale, rt);
				}
				ctx.stroke();

				if (hasSelectedTrace) {
					ctx.strokeStyle = '#16A34A';
					ctx.lineWidth = 2.2;
					ctx.setLineDash([3, 8]);
					ctx.lineDashOffset = -(flowOffset + 5.5);
					ctx.beginPath();
					for (const tr of demoFlowList) {
						const a = pinToMm(tr.from);
						const b = pinToMm(tr.to);
						ctx.moveTo(toX(a.xMm), toY(a.yMm));
						ctx.lineTo(toX(b.xMm), toY(b.yMm));
					}
					for (const rt of rawFlowList) {
						traceSegment(ctx, toX, toY, scale, rt);
					}
					ctx.stroke();
				}

				ctx.restore();
			}
		}

		// 2. ABOVE THAT: Copper-like Pads Overlay (Visible ON / OFF)
		if (showPads) {
			for (const pad of board.gerberPads) {
				if (layerView !== 'both' && (pad.side ?? 'top') !== layerView) continue;

				const px = toX(pad.xMm);
				const py = toY(pad.yMm);
				const pw = Math.max(4, pad.wMm * scale);
				const ph = Math.max(4, pad.hMm * scale);
				const isBottom = pad.side === 'bottom';
				const isOffGrid = pad.pin === null;
				const isSel = selectedPad?.id === pad.id;
				const isConnectedPeer = !isSel && connectivity.connectedPadIds.has(pad.id);

				ctx.fillStyle = isBottom
					? 'rgba(220, 38, 38, 0.38)'
					: isOffGrid
						? 'rgba(15, 20, 17, 0.28)'
						: 'rgba(22, 163, 74, 0.45)';
				ctx.strokeStyle = isSel
					? '#0F1411'
					: isConnectedPeer
						? '#16A34A'
						: isBottom
							? '#B91C1C'
							: isOffGrid
								? '#0F1411'
								: '#15803D';
				ctx.lineWidth = isSel ? 2.6 : isConnectedPeer ? 2.2 : 1.4;

				ctx.beginPath();
				if (pad.shape === 'rect') {
					ctx.roundRect(px - pw / 2, py - ph / 2, pw, ph, 2);
				} else if (pad.shape === 'obround') {
					ctx.roundRect(px - pw / 2, py - ph / 2, pw, ph, Math.min(pw, ph) / 2);
				} else {
					ctx.arc(px, py, pw / 2, 0, Math.PI * 2);
				}
				ctx.fill();
				ctx.stroke();
			}
		}

		// 3. TOP LAYER: Drill Holes
		if (showDrills && board.drillHoles?.length) {
			ctx.fillStyle = '#FFFFFF';
			ctx.strokeStyle = '#0F1411';
			ctx.lineWidth = 1;
			for (const hole of board.drillHoles) {
				const r = Math.max(1.8, (hole.diaMm * scale) / 2);
				ctx.beginPath();
				ctx.arc(toX(hole.xMm), toY(hole.yMm), r, 0, Math.PI * 2);
				ctx.fill();
				ctx.stroke();
			}
		}

		// Optional N×N Contact Pin Targets
		if (showGridPins) {
			const totalPins = gridSize * gridSize;
			ctx.strokeStyle = '#DC2626';
			ctx.lineWidth = 1.2;
			ctx.setLineDash([2, 2]);
			for (let i = 1; i <= totalPins; i++) {
				const pt = pinToMm(i);
				ctx.beginPath();
				ctx.arc(toX(pt.xMm), toY(pt.yMm), Math.max(2.5, Math.min(5, scale * 0.4)), 0, Math.PI * 2);
				ctx.stroke();
			}
			ctx.setLineDash([]);
		}

		ctx.restore();
	}

	// Schedule GPU repaint (continuous 60fps loop when Track Flow is ON)
	$effect(() => {
		void board;
		void gridSize;
		void layerView;
		void showPads;
		void showCopper;
		void showCopperFill;
		void showDrills;
		void showGridPins;
		void showTrackFlow;
		void zoom;
		void panX;
		void panY;
		void selectedPad;
		void connectivity;

		if (!showTrackFlow) {
			const raf = requestAnimationFrame(draw);
			return () => cancelAnimationFrame(raf);
		}

		let running = true;
		let rafId = 0;
		const tick = () => {
			if (!running) return;
			flowOffset = (flowOffset + 0.55) % 22;
			draw();
			rafId = requestAnimationFrame(tick);
		};
		rafId = requestAnimationFrame(tick);
		return () => {
			running = false;
			cancelAnimationFrame(rafId);
		};
	});

	/** @param {MouseEvent} e */
	function handleMouseDown(e) {
		isDragging = true;
		dragMoved = false;
		dragStartX = e.clientX - panX;
		dragStartY = e.clientY - panY;
	}

	/** @param {MouseEvent} e */
	function handleMouseMove(e) {
		if (!isDragging) return;
		const nx = e.clientX - dragStartX;
		const ny = e.clientY - dragStartY;
		if (Math.abs(nx - panX) > 3 || Math.abs(ny - panY) > 3) {
			dragMoved = true;
		}
		panX = nx;
		panY = ny;
	}

	/** @param {MouseEvent} e */
	function handleMouseUp(e) {
		if (!isDragging) return;
		isDragging = false;

		if (!dragMoved && canvasEl && showPads) {
			const rect = canvasEl.getBoundingClientRect();
			const clickX = ((e.clientX - rect.left) / rect.width) * LOGICAL_SIZE;
			const clickY = ((e.clientY - rect.top) / rect.height) * LOGICAL_SIZE;
			const { scale, tx, ty } = getTransform();

			let bestPad = null;
			let bestDist = Infinity;
			for (const pad of board.gerberPads) {
				if (layerView !== 'both' && (pad.side ?? 'top') !== layerView) continue;
				const px = tx + pad.xMm * scale;
				const py = ty + pad.yMm * scale;
				const hitRadius = Math.max(8, (Math.max(pad.wMm, pad.hMm) * scale) / 2 + 4);
				const dist = Math.hypot(clickX - px, clickY - py);
				if (dist <= hitRadius && dist < bestDist) {
					bestDist = dist;
					bestPad = pad;
				}
			}
			onSelectPad(bestPad);
		}
	}

	export function resetPan() {
		panX = 0;
		panY = 0;
	}
</script>

<div class="relative flex items-center justify-center">
	<canvas
		bind:this={canvasEl}
		onmousedown={handleMouseDown}
		onmousemove={handleMouseMove}
		onmouseup={handleMouseUp}
		onmouseleave={() => (isDragging = false)}
		style="width: {LOGICAL_SIZE}px; height: {LOGICAL_SIZE}px; will-change: transform;"
		class="max-w-full rounded-xl border-2 border-black bg-white shadow-[4px_4px_0px_#0f1411] {isDragging
			? 'cursor-grabbing'
			: 'cursor-grab'}"
	></canvas>
</div>
