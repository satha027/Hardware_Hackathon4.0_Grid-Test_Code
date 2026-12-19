import JSZip from 'jszip';

/**
 * RS-274X Gerber, Excellon Drill, and .ZIP bundle parser for GridTest.
 * Supports modal G01/G02/G03 (lines & arcs), G36/G37 regions, %LPD/%LPC polarity, and Top/Bottom layers.
 */

/**
 * @typedef {Object} GerberPad
 * @property {string} id
 * @property {number} xMm
 * @property {number} yMm
 * @property {number} wMm
 * @property {number} hMm
 * @property {'circle' | 'rect' | 'obround'} shape
 * @property {string} net
 * @property {number | null} pin
 * @property {boolean} [plated]
 * @property {string} [layer]
 * @property {'top' | 'bottom'} [side]
 */

/**
 * @typedef {Object} GerberTrace
 * @property {string} net
 * @property {number} x1Mm
 * @property {number} y1Mm
 * @property {number} x2Mm
 * @property {number} y2Mm
 * @property {number} widthMm
 * @property {boolean} [broken]
 * @property {string} [layer]
 * @property {'top' | 'bottom'} [side]
 * @property {'line' | 'cw' | 'ccw'} [arcDir]
 * @property {number} [iMm]
 * @property {number} [jMm]
 * @property {'dark' | 'clear'} [polarity]
 */

/**
 * @typedef {Object} GerberPolygon
 * @property {{ xMm: number, yMm: number }[]} points
 * @property {string} layer
 * @property {'top' | 'bottom'} [side]
 * @property {'dark' | 'clear'} [polarity]
 */

/**
 * @typedef {Object} DrillHole
 * @property {number} xMm
 * @property {number} yMm
 * @property {number} diaMm
 */

/**
 * @typedef {Object} ParsedBundleResult
 * @property {GerberPad[]} pads
 * @property {GerberTrace[]} traces
 * @property {GerberTrace[]} outlineTraces
 * @property {GerberPolygon[]} polygons
 * @property {DrillHole[]} drills
 * @property {{ minX: number, minY: number, maxX: number, maxY: number, widthMm: number, heightMm: number }} bounds
 * @property {string[]} layers
 * @property {number} rawCount
 */

/**
 * Parse a single RS-274X Gerber text into raw millimeter primitives.
 * @param {string} text
 * @param {string} [layerName]
 * @param {'top' | 'bottom'} [side]
 * @returns {{
 *   pads: { x: number, y: number, w: number, h: number, shape: 'circle' | 'rect' | 'obround', layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[],
 *   traces: { x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[],
 *   polygons: { points: { x: number, y: number }[], layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[],
 *   unit: 'mm' | 'in'
 * }}
 */
export function parseGerberRaw(text, layerName = 'F.Cu', side = 'top') {
	let unit = /** @type {'mm' | 'in'} */ ('mm');
	let zeroMode = /** @type {'L' | 'T'} */ ('L');
	let intDigits = 4;
	let decDigits = 6;

	/** @type {Map<number, { shape: 'circle' | 'rect' | 'obround', w: number, h: number }>} */
	const apertures = new Map();

	const unitMatch = text.match(/%MO(IN|MM)\*%/i);
	if (unitMatch) {
		unit = unitMatch[1].toUpperCase() === 'IN' ? 'in' : 'mm';
	}

	const fsMatch = text.match(/%FS([LT])([AI])X(\d)(\d)Y(\d)(\d)\*%/i);
	if (fsMatch) {
		zeroMode = /** @type {'L' | 'T'} */ (fsMatch[1].toUpperCase());
		intDigits = Number(fsMatch[3]);
		decDigits = Number(fsMatch[4]);
	} else {
		intDigits = 2;
		decDigits = 4;
	}

	const scaleToMm = unit === 'in' ? 25.4 : 1;

	const adRegex = /%ADD(\d+)([A-Za-z0-9_]+)(?:,([^%*]+))?\*%/g;
	let m;
	while ((m = adRegex.exec(text)) !== null) {
		const code = Number(m[1]);
		const typeStr = m[2].toUpperCase();
		const params = (m[3] ?? '').split('X').map(Number).filter((n) => !Number.isNaN(n));
		const w = (params[0] ?? 1.0) * scaleToMm;
		const h = (params[1] ?? params[0] ?? 1.0) * scaleToMm;

		/** @type {'circle' | 'rect' | 'obround'} */
		let shape = 'circle';
		if (typeStr === 'R' || typeStr.includes('RECT')) shape = 'rect';
		else if (typeStr === 'O' || typeStr.includes('OBROUND')) shape = 'obround';

		apertures.set(code, {
			shape,
			w: Math.max(0.05, w),
			h: Math.max(0.05, h)
		});
	}

	/** @param {string} raw */
	const parseCoord = (raw) => {
		const sign = raw.startsWith('-') ? -1 : 1;
		let digits = raw.replace(/^[+-]/, '');
		if (zeroMode === 'T') {
			digits = digits.padEnd(intDigits + decDigits, '0');
		}
		const val = Number(digits) / Math.pow(10, decDigits);
		return sign * val * scaleToMm;
	};

	let curX = 0;
	let curY = 0;
	let curAperture = 10;
	let modalD = 2;
	let gMode = /** @type {1 | 2 | 3} */ (1); // 1 = linear, 2 = CW arc, 3 = CCW arc
	let polarity = /** @type {'dark' | 'clear'} */ ('dark');
	let inRegion = false;
	/** @type {{ x: number, y: number }[]} */
	let regionPts = [];

	/** @type {{ x: number, y: number, w: number, h: number, shape: 'circle' | 'rect' | 'obround', layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[]} */
	const pads = [];
	/** @type {{ x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[]} */
	const traces = [];
	/** @type {{ points: { x: number, y: number }[], layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[]} */
	const polygons = [];

	const body = text
		.replace(/%LP([DC])\*%/gi, (_, pol) => `\n__POL_${pol.toUpperCase()}__\n`)
		.replace(/%[\s\S]*?%/g, '');
	const commands = body.split(/\*|\r?\n/);

	for (const rawCmd of commands) {
		let cmd = rawCmd.replace(/\s+/g, '');
		if (!cmd || cmd.startsWith('G04')) continue;

		if (cmd === '__POL_D__') {
			polarity = 'dark';
			continue;
		}
		if (cmd === '__POL_C__') {
			polarity = 'clear';
			continue;
		}

		if (cmd.includes('G36')) {
			inRegion = true;
			regionPts = [];
			cmd = cmd.replace(/G36/g, '');
			if (!cmd) continue;
		}
		if (cmd.includes('G37')) {
			if (inRegion && regionPts.length >= 3) {
				polygons.push({ points: regionPts, layer: layerName, side, polarity });
			}
			inRegion = false;
			regionPts = [];
			cmd = cmd.replace(/G37/g, '');
			if (!cmd) continue;
		}

		if (/^G0?1$/.test(cmd)) {
			gMode = 1;
			continue;
		}
		if (/^G0?2$/.test(cmd)) {
			gMode = 2;
			continue;
		}
		if (/^G0?3$/.test(cmd)) {
			gMode = 3;
			continue;
		}

		const dMatch = cmd.match(/(?:^|G0?[123]|G54)D0?(\d+)$/);
		if (dMatch && !cmd.includes('X') && !cmd.includes('Y')) {
			const code = Number(dMatch[1]);
			if (code >= 10) curAperture = code;
			else if (code === 1 || code === 2 || code === 3) modalD = code;
			continue;
		}

		if (/^(?:G\d+|M\d+)$/.test(cmd)) continue;

		const coordMatch = cmd.match(
			/^(?:G0?([123]))?(?:X([+-]?\d+))?(?:Y([+-]?\d+))?(?:I([+-]?\d+))?(?:J([+-]?\d+))?(?:D0?([123]))?$/
		);
		if (coordMatch && (coordMatch[2] || coordMatch[3] || coordMatch[4] || coordMatch[5] || coordMatch[6])) {
			if (coordMatch[1]) {
				const gm = Number(coordMatch[1]);
				if (gm === 1 || gm === 2 || gm === 3) gMode = gm;
			}
			const nextX = coordMatch[2] ? parseCoord(coordMatch[2]) : curX;
			const nextY = coordMatch[3] ? parseCoord(coordMatch[3]) : curY;
			const iOff = coordMatch[4] ? parseCoord(coordMatch[4]) : 0;
			const jOff = coordMatch[5] ? parseCoord(coordMatch[5]) : 0;
			if (coordMatch[6]) {
				modalD = Number(coordMatch[6]);
			}

			const dOp = modalD;
			const ap = apertures.get(curAperture) ?? { shape: 'circle', w: 0.8, h: 0.8 };

			if (inRegion) {
				if (dOp === 1 || dOp === 2) {
					if (gMode === 1 || (iOff === 0 && jOff === 0) || dOp === 2) {
						regionPts.push({ x: nextX, y: nextY });
					} else {
						// Sample G02/G03 arc inside G36/G37 region
						const cx = curX + iOff;
						const cy = curY + jOff;
						const r = Math.hypot(curX - cx, curY - cy);
						const a1 = Math.atan2(curY - cy, curX - cx);
						const a2 = Math.atan2(nextY - cy, nextX - cx);
						let delta = a2 - a1;
						if (gMode === 2 && delta >= 0) delta -= Math.PI * 2;
						if (gMode === 3 && delta <= 0) delta += Math.PI * 2;
						const steps = 10;
						for (let s = 1; s <= steps; s++) {
							const ang = a1 + (delta * s) / steps;
							regionPts.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
						}
					}
				}
			} else if (dOp === 1) {
				const arcDir = gMode === 2 ? 'cw' : gMode === 3 ? 'ccw' : 'line';
				if (nextX !== curX || nextY !== curY || arcDir !== 'line') {
					traces.push({
						x1: curX,
						y1: curY,
						x2: nextX,
						y2: nextY,
						w: ap.w,
						layer: layerName,
						side,
						arcDir,
						i: iOff,
						j: jOff,
						polarity
					});
				}
			} else if (dOp === 3) {
				pads.push({
					x: nextX,
					y: nextY,
					w: ap.w,
					h: ap.h,
					shape: ap.shape,
					layer: layerName,
					side,
					polarity
				});
			}

			curX = nextX;
			curY = nextY;
		}
	}

	return { pads, traces, polygons, unit };
}

/**
 * Parse an Excellon drill file (.drl / .xln).
 * @param {string} text
 * @returns {{ x: number, y: number, dia: number }[]}
 */
export function parseExcellonRaw(text) {
	let isMetric = true;
	let decDigits = 3;
	/** @type {Map<string, number>} */
	const tools = new Map();
	let currentTool = 'T1';
	/** @type {{ x: number, y: number, dia: number }[]} */
	const holes = [];
	let curX = 0;
	let curY = 0;

	const lines = text.split(/\r?\n/);
	for (const raw of lines) {
		const line = raw.trim().toUpperCase();
		if (!line || line.startsWith(';')) continue;

		if (line.includes('INCH')) {
			isMetric = false;
			decDigits = 4;
			continue;
		}
		if (line.includes('METRIC')) {
			isMetric = true;
			decDigits = 3;
			continue;
		}

		const toolDef = line.match(/^(T\d+).*?C([0-9.]+)/);
		if (toolDef) {
			const dia = Number(toolDef[2]) * (isMetric ? 1 : 25.4);
			tools.set(toolDef[1], dia);
			continue;
		}

		const toolSel = line.match(/^(T\d+)$/);
		if (toolSel) {
			currentTool = toolSel[1];
			continue;
		}

		const coord = line.match(/^(?:X([+-]?[0-9.]+))?(?:Y([+-]?[0-9.]+))?$/);
		if (coord && (coord[1] || coord[2])) {
			const scale = isMetric ? 1 : 25.4;
			const parseNum = (/** @type {string} */ s) =>
				s.includes('.') ? Number(s) * scale : (Number(s) / Math.pow(10, decDigits)) * scale;
			if (coord[1]) curX = parseNum(coord[1]);
			if (coord[2]) curY = parseNum(coord[2]);
			holes.push({
				x: curX,
				y: curY,
				dia: tools.get(currentTool) ?? 0.8
			});
		}
	}

	return holes;
}

/**
 * Normalize raw layers into a unified bounding box & map pads to the 8x8 2.54 mm grid.
 * @param {{
 *   rawPads: { x: number, y: number, w: number, h: number, shape: 'circle' | 'rect' | 'obround', layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[],
 *   rawTraces: { x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[],
 *   rawOutlineTraces: { x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[],
 *   rawPolygons: { points: { x: number, y: number }[], layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[],
 *   rawDrills: { x: number, y: number, dia: number }[],
 *   layers: string[]
 * }} input
 * @returns {ParsedBundleResult}
 */
function normalizeBundle({ rawPads, rawTraces, rawOutlineTraces, rawPolygons, rawDrills, layers }) {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

	const expand = (/** @type {number} */ x, /** @type {number} */ y) => {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	};

	for (const t of rawOutlineTraces) {
		expand(t.x1, t.y1);
		expand(t.x2, t.y2);
	}
	for (const p of rawPads) {
		expand(p.x - p.w / 2, p.y - p.h / 2);
		expand(p.x + p.w / 2, p.y + p.h / 2);
	}
	for (const t of rawTraces) {
		expand(t.x1, t.y1);
		expand(t.x2, t.y2);
	}
	for (const poly of rawPolygons) {
		for (const pt of poly.points) {
			expand(pt.x, pt.y);
		}
	}
	for (const d of rawDrills) {
		expand(d.x, d.y);
	}

	if (!Number.isFinite(minX)) {
		return {
			pads: [],
			traces: [],
			outlineTraces: [],
			polygons: [],
			drills: [],
			bounds: { minX: 0, minY: 0, maxX: 18, maxY: 18, widthMm: 18, heightMm: 18 },
			layers,
			rawCount: 0
		};
	}

	const widthMm = Math.max(1, Number((maxX - minX).toFixed(2)));
	const heightMm = Math.max(1, Number((maxY - minY).toFixed(2)));

	// Only expose dark-polarity D03 flashes as inspectable pads
	/** @type {GerberPad[]} */
	const pads = rawPads
		.filter((p) => p.polarity === 'dark')
		.map((p, idx) => {
			const xMm = Number((p.x - minX).toFixed(2));
			const yMm = Number((maxY - p.y).toFixed(2));
			const colFloat = xMm / 2.54 + 1;
			const rowFloat = yMm / 2.54 + 1;
			const col = Math.round(colFloat);
			const row = Math.round(rowFloat);
			const onGrid =
				row >= 1 &&
				row <= 8 &&
				col >= 1 &&
				col <= 8 &&
				Math.abs(colFloat - col) < 0.28 &&
				Math.abs(rowFloat - row) < 0.28;

			return {
				id: `PAD-${idx + 1}`,
				xMm,
				yMm,
				wMm: Number(p.w.toFixed(2)),
				hMm: Number(p.h.toFixed(2)),
				shape: p.shape,
				net: `${p.side.toUpperCase()}_NET_${(idx % 8) + 1}`,
				pin: onGrid ? (row - 1) * 8 + col : null,
				plated: true,
				layer: p.layer,
				side: p.side
			};
		});

	/** @type {GerberTrace[]} */
	const traces = rawTraces.map((t, idx) => ({
		net: `${t.side.toUpperCase()}_NET_${(idx % 8) + 1}`,
		x1Mm: Number((t.x1 - minX).toFixed(2)),
		y1Mm: Number((maxY - t.y1).toFixed(2)),
		x2Mm: Number((t.x2 - minX).toFixed(2)),
		y2Mm: Number((maxY - t.y2).toFixed(2)),
		widthMm: Number(t.w.toFixed(2)),
		layer: t.layer,
		side: t.side,
		arcDir: t.arcDir,
		iMm: Number(t.i.toFixed(2)),
		jMm: Number((-t.j).toFixed(2)), // Y-flip for I/J offset
		polarity: t.polarity
	}));

	/** @type {GerberTrace[]} */
	const outlineTraces = rawOutlineTraces.map((t) => ({
		net: 'EDGE_CUTS',
		x1Mm: Number((t.x1 - minX).toFixed(2)),
		y1Mm: Number((maxY - t.y1).toFixed(2)),
		x2Mm: Number((t.x2 - minX).toFixed(2)),
		y2Mm: Number((maxY - t.y2).toFixed(2)),
		widthMm: Number(t.w.toFixed(2)),
		layer: t.layer,
		arcDir: t.arcDir,
		iMm: Number(t.i.toFixed(2)),
		jMm: Number((-t.j).toFixed(2)),
		polarity: 'dark'
	}));

	/** @type {GerberPolygon[]} */
	const polygons = rawPolygons.map((poly) => ({
		layer: poly.layer,
		side: poly.side,
		polarity: poly.polarity,
		points: poly.points.map((pt) => ({
			xMm: Number((pt.x - minX).toFixed(2)),
			yMm: Number((maxY - pt.y).toFixed(2))
		}))
	}));

	/** @type {DrillHole[]} */
	const drills = rawDrills.map((d) => ({
		xMm: Number((d.x - minX).toFixed(2)),
		yMm: Number((maxY - d.y).toFixed(2)),
		diaMm: Number(d.dia.toFixed(2))
	}));

	return {
		pads,
		traces,
		outlineTraces,
		polygons,
		drills,
		bounds: { minX: 0, minY: 0, maxX: widthMm, maxY: heightMm, widthMm, heightMm },
		layers,
		rawCount: pads.length + traces.length + outlineTraces.length + polygons.length + drills.length
	};
}

/**
 * Parse a single Gerber text string into a normalized bundle.
 * @param {string} text
 * @param {string} [filename]
 * @returns {ParsedBundleResult}
 */
export function parseGerberText(text, filename = 'gerber.gbr') {
	const side = /b[_.-]?cu|\.gbl|bot|bottom/i.test(filename) ? 'bottom' : 'top';
	const raw = parseGerberRaw(text, filename, side);
	return normalizeBundle({
		rawPads: raw.pads,
		rawTraces: raw.traces,
		rawOutlineTraces: [],
		rawPolygons: raw.polygons,
		rawDrills: [],
		layers: [filename]
	});
}

/**
 * Parse either a .ZIP Gerber bundle or a single .gbr/.drl file.
 * @param {File} file
 * @returns {Promise<ParsedBundleResult>}
 */
export async function parseGerberFileOrZip(file) {
	if (/\.zip$/i.test(file.name)) {
		const buf = await file.arrayBuffer();
		const zip = await JSZip.loadAsync(buf);

		/** @type {{ x: number, y: number, w: number, h: number, shape: 'circle' | 'rect' | 'obround', layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[]} */
		const rawPads = [];
		/** @type {{ x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[]} */
		const rawTraces = [];
		/** @type {{ x1: number, y1: number, x2: number, y2: number, w: number, layer: string, side: 'top' | 'bottom', arcDir: 'line' | 'cw' | 'ccw', i: number, j: number, polarity: 'dark' | 'clear' }[]} */
		const rawOutlineTraces = [];
		/** @type {{ points: { x: number, y: number }[], layer: string, side: 'top' | 'bottom', polarity: 'dark' | 'clear' }[]} */
		const rawPolygons = [];
		/** @type {{ x: number, y: number, dia: number }[]} */
		const rawDrills = [];
		/** @type {string[]} */
		const layers = [];

		for (const [entryName, entry] of Object.entries(zip.files)) {
			if (entry.dir) continue;
			const base = entryName.split('/').pop() ?? entryName;

			if (/\.(pdf|png|jpg|svg|json|md|csv|pos|xml|zip|gbrjob)$/i.test(base)) continue;

			const lower = base.toLowerCase();
			const isDrill = /\.(drl|xln)$/i.test(lower) || /(?:^|[-_.])(pth|npth|drill)(?:[-_.]|$)/i.test(lower);
			const isOutline = /\.(gko|gm1)$/i.test(lower) || /edge[_.-]?cuts|outline|border/i.test(lower);
			const isNonCopper =
				/\.(gto|gbo|gts|gbs|gtp|gbp)$/i.test(lower) ||
				/silk|mask|paste|fab|crtyd|courtyard|adhes|dwgs|cmts|eco|margin/i.test(lower);
			const isCopper =
				!isNonCopper &&
				!isOutline &&
				!isDrill &&
				(/\.(gtl|gbl)$/i.test(lower) ||
					/(?:^|[-_.])(f[_.-]?cu|b[_.-]?cu|in\d+[_.-]?cu|copper|top|bot|bottom)(?:[-_.]|$)/i.test(lower));

			if (!isDrill && !isOutline && !isCopper) continue;

			const content = await entry.async('string');

			if (isDrill && !content.includes('%FS')) {
				const holes = parseExcellonRaw(content);
				if (holes.length > 0) {
					rawDrills.push(...holes);
					layers.push(base);
				}
			} else if (isOutline) {
				const parsed = parseGerberRaw(content, base, 'top');
				if (parsed.traces.length > 0) {
					rawOutlineTraces.push(...parsed.traces);
					layers.push(base);
				}
			} else {
				/** @type {'top' | 'bottom'} */
				const side = /b[_.-]?cu|\.gbl|bot|bottom/i.test(lower) ? 'bottom' : 'top';
				const parsed = parseGerberRaw(content, base, side);
				if (parsed.pads.length > 0 || parsed.traces.length > 0 || parsed.polygons.length > 0) {
					rawPads.push(...parsed.pads);
					rawTraces.push(...parsed.traces);
					rawPolygons.push(...parsed.polygons);
					layers.push(base);
				}
			}
		}

		return normalizeBundle({
			rawPads,
			rawTraces,
			rawOutlineTraces,
			rawPolygons,
			rawDrills,
			layers
		});
	}

	const text = await file.text();
	if (/\.(drl|xln)$/i.test(file.name) && !text.includes('%FS')) {
		const drills = parseExcellonRaw(text);
		return normalizeBundle({
			rawPads: [],
			rawTraces: [],
			rawOutlineTraces: [],
			rawPolygons: [],
			rawDrills: drills,
			layers: [file.name]
		});
	}

	return parseGerberText(text, file.name);
}

/**
 * Trace connected copper track segments and peer pads starting from a selected Gerber pad.
 * @param {{
 *   gerberPads: GerberPad[],
 *   rawGerberTraces?: GerberTrace[],
 *   traces?: { net: string, from: number, to: number, broken?: boolean }[]
 * }} board
 * @param {GerberPad | null} startPad
 * @returns {{
 *   connectedPadIds: Set<string>,
 *   connectedRawTraces: GerberTrace[],
 *   connectedDemoTraces: { net: string, from: number, to: number, broken?: boolean }[]
 * }}
 */
export function tracePadConnectivity(board, startPad) {
	/** @type {Set<string>} */
	const connectedPadIds = new Set();
	/** @type {GerberTrace[]} */
	const connectedRawTraces = [];
	/** @type {{ net: string, from: number, to: number, broken?: boolean }[]} */
	const connectedDemoTraces = [];

	if (!startPad) {
		return { connectedPadIds, connectedRawTraces, connectedDemoTraces };
	}

	connectedPadIds.add(startPad.id);

	// 1. Demo board traces (net-based)
	if (board.traces?.length) {
		for (const tr of board.traces) {
			if (tr.net === startPad.net && !tr.broken) {
				connectedDemoTraces.push(tr);
			}
		}
		for (const p of board.gerberPads) {
			if (p.net === startPad.net) {
				connectedPadIds.add(p.id);
			}
		}
	}

	// 2. Real parsed RS-274X Gerber traces (layer-aware geometric BFS with tight copper tolerances)
	const rawTracesAll = (board.rawGerberTraces ?? []).filter((t) => t.polarity !== 'clear');
	const drills = /** @type {DrillHole[]} */ (/** @type {any} */ (board).drillHoles ?? []);
	if (rawTracesAll.length > 0) {
		/**
		 * @param {number} px @param {number} py
		 * @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2
		 */
		const pointToSegDistSq = (px, py, x1, y1, x2, y2) => {
			const dx = x2 - x1;
			const dy = y2 - y1;
			const lenSq = dx * dx + dy * dy;
			if (lenSq === 0) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
			const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
			const projX = x1 + t * dx;
			const projY = y1 + t * dy;
			return (px - projX) * (px - projX) + (py - projY) * (py - projY);
		};

		// Spatial index for pads & drills (1 mm cells) to quickly detect if a vertex lands on a pad/via
		/** @type {Map<string, { x: number, y: number }[]>} */
		const padCellMap = new Map();
		/** @param {number} x @param {number} y */
		const addAnchor = (x, y) => {
			const cx = Math.round(x);
			const cy = Math.round(y);
			const key = `${cx},${cy}`;
			let arr = padCellMap.get(key);
			if (!arr) {
				arr = [];
				padCellMap.set(key, arr);
			}
			arr.push({ x, y });
		};
		for (const p of board.gerberPads) addAnchor(p.xMm, p.yMm);
		for (const d of drills) addAnchor(d.xMm, d.yMm);

		/** @param {number} x @param {number} y */
		const isNearPadOrDrill = (x, y) => {
			const cx = Math.round(x);
			const cy = Math.round(y);
			const rSq = 0.22 * 0.22;
			for (let dx = -1; dx <= 1; dx++) {
				for (let dy = -1; dy <= 1; dy++) {
					const arr = padCellMap.get(`${cx + dx},${cy + dy}`);
					if (!arr) continue;
					for (const a of arr) {
						if ((x - a.x) * (x - a.x) + (y - a.y) * (y - a.y) <= rSq) return true;
					}
				}
			}
			return false;
		};

		// Exclude closed copper-pour clearance contours / hatch polygons from signal traces
		// (e.g. Eagle/EasyEDA D01 polygon outlines that wrap around pad clearances without ending at pad centers)
		/** @type {Map<string, number[]>} */
		const epBuckets = new Map();
		/** @param {string} layer @param {number} x @param {number} y */
		const epKey = (layer, x, y) => `${layer}|${Math.round(x * 50)},${Math.round(y * 50)}`;
		for (let i = 0; i < rawTracesAll.length; i++) {
			const t = rawTracesAll[i];
			const layer = t.layer || '';
			for (const [vx, vy] of [
				[t.x1Mm, t.y1Mm],
				[t.x2Mm, t.y2Mm]
			]) {
				const k = epKey(layer, vx, vy);
				let list = epBuckets.get(k);
				if (!list) {
					list = [];
					epBuckets.set(k, list);
				}
				list.push(i);
			}
		}

		/** @param {string} layer @param {number} x @param {number} y */
		const getNeighborsAt = (layer, x, y) => {
			const gx = Math.round(x * 50);
			const gy = Math.round(y * 50);
			/** @type {number[]} */
			const out = [];
			for (let dx = -1; dx <= 1; dx++) {
				for (let dy = -1; dy <= 1; dy++) {
					const list = epBuckets.get(`${layer}|${gx + dx},${gy + dy}`);
					if (list) {
						for (const id of list) out.push(id);
					}
				}
			}
			return out;
		};

		/** @type {boolean[]} */
		const compSeen = new Array(rawTracesAll.length).fill(false);
		/** @type {boolean[]} */
		const isPourContour = new Array(rawTracesAll.length).fill(false);

		for (let i = 0; i < rawTracesAll.length; i++) {
			if (compSeen[i]) continue;
			const comp = [i];
			compSeen[i] = true;
			let ptr = 0;
			let openEnds = 0;
			let padHits = 0;
			let widthSum = 0;

			while (ptr < comp.length) {
				const idx = comp[ptr++];
				const t = rawTracesAll[idx];
				const layer = t.layer || '';
				widthSum += t.widthMm;

				const pts = [
					[t.x1Mm, t.y1Mm],
					[t.x2Mm, t.y2Mm]
				];
				for (const [vx, vy] of pts) {
					if (isNearPadOrDrill(vx, vy)) padHits++;
					const nbrs = getNeighborsAt(layer, vx, vy);
					let deg = 0;
					for (const nIdx of nbrs) {
						const nt = rawTracesAll[nIdx];
						if (Math.abs(nt.widthMm - t.widthMm) > 0.03) continue;
						const d1 = (nt.x1Mm - vx) * (nt.x1Mm - vx) + (nt.y1Mm - vy) * (nt.y1Mm - vy);
						const d2 = (nt.x2Mm - vx) * (nt.x2Mm - vx) + (nt.y2Mm - vy) * (nt.y2Mm - vy);
						if (d1 <= 0.0009 || d2 <= 0.0009) {
							deg++;
							if (!compSeen[nIdx]) {
								compSeen[nIdx] = true;
								comp.push(nIdx);
							}
						}
					}
					if (deg <= 1) openEnds++;
				}
			}

			const avgW = widthSum / comp.length;
			const isContour =
				(comp.length >= 6 && padHits === 0 && (openEnds === 0 || (comp.length >= 16 && openEnds <= 2))) ||
				(comp.length >= 12 && openEnds === 0 && padHits <= 2 && avgW <= 0.25);

			if (isContour) {
				for (const idx of comp) isPourContour[idx] = true;
			}
		}

		const rawTraces = rawTracesAll.filter((_, i) => !isPourContour[i]);
		if (rawTraces.length === 0) {
			return { connectedPadIds, connectedRawTraces, connectedDemoTraces };
		}

		const TOL = 0.05; // 0.05 mm strict copper-to-copper touch tolerance (won't jump isolation clearances)
		const TOL_SQ = TOL * TOL;

		/** @param {number} x @param {number} y */
		const nearDrill = (x, y) => {
			for (const d of drills) {
				const r = Math.max(0.25, d.diaMm / 2 + 0.08);
				if ((x - d.xMm) * (x - d.xMm) + (y - d.yMm) * (y - d.yMm) <= r * r) return true;
			}
			return false;
		};

		/**
		 * @param {GerberTrace} a @param {GerberTrace} b
		 */
		const segmentsTouch = (a, b) => {
			const sameLayer = !a.layer || !b.layer || a.layer === b.layer;
			const a1OnB = pointToSegDistSq(a.x1Mm, a.y1Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm) <= TOL_SQ;
			const a2OnB = pointToSegDistSq(a.x2Mm, a.y2Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm) <= TOL_SQ;
			const b1OnA = pointToSegDistSq(b.x1Mm, b.y1Mm, a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm) <= TOL_SQ;
			const b2OnA = pointToSegDistSq(b.x2Mm, b.y2Mm, a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm) <= TOL_SQ;
			if (!a1OnB && !a2OnB && !b1OnA && !b2OnA) return false;
			if (sameLayer) return true;
			return (
				(a1OnB && nearDrill(a.x1Mm, a.y1Mm)) ||
				(a2OnB && nearDrill(a.x2Mm, a.y2Mm)) ||
				(b1OnA && nearDrill(b.x1Mm, b.y1Mm)) ||
				(b2OnA && nearDrill(b.x2Mm, b.y2Mm))
			);
		};

		/**
		 * @param {GerberTrace} t
		 * @param {GerberPad} pad
		 */
		const traceTouchesPad = (t, pad) => {
			const epRad = Math.min(0.22, Math.max(0.14, Math.min(pad.wMm, pad.hMm) * 0.16));
			const epRadSq = epRad * epRad;
			const d1Sq = (t.x1Mm - pad.xMm) * (t.x1Mm - pad.xMm) + (t.y1Mm - pad.yMm) * (t.y1Mm - pad.yMm);
			if (d1Sq <= epRadSq) return true;
			const d2Sq = (t.x2Mm - pad.xMm) * (t.x2Mm - pad.xMm) + (t.y2Mm - pad.yMm) * (t.y2Mm - pad.yMm);
			if (d2Sq <= epRadSq) return true;
			return pointToSegDistSq(pad.xMm, pad.yMm, t.x1Mm, t.y1Mm, t.x2Mm, t.y2Mm) <= 0.12 * 0.12;
		};

		/** @type {boolean[]} */
		const visited = new Array(rawTraces.length).fill(false);
		/** @type {number[]} */
		const queue = [];

		// Seed queue ONLY with signal traces that terminate at or pass through the center of startPad
		for (let i = 0; i < rawTraces.length; i++) {
			if (traceTouchesPad(rawTraces[i], startPad)) {
				visited[i] = true;
				queue.push(i);
			}
		}

		let head = 0;
		while (head < queue.length && head < 4000) {
			const idx = queue[head++];
			const cur = rawTraces[idx];
			connectedRawTraces.push(cur);

			for (let j = 0; j < rawTraces.length; j++) {
				if (visited[j]) continue;
				if (segmentsTouch(cur, rawTraces[j])) {
					visited[j] = true;
					queue.push(j);
				}
			}
		}

		for (const pad of board.gerberPads) {
			if (connectedPadIds.has(pad.id)) continue;
			for (const t of connectedRawTraces) {
				if (traceTouchesPad(t, pad)) {
					connectedPadIds.add(pad.id);
					break;
				}
			}
		}
	}

	return { connectedPadIds, connectedRawTraces, connectedDemoTraces };
}

/**
 * Extract unique testable pad-to-pad connections from a parsed Gerber board.
 * Groups pads into connected nets via tracePadConnectivity and emits representative pairs.
 * @param {{
 *   gerberPads: GerberPad[],
 *   rawGerberTraces?: GerberTrace[],
 *   traces?: { net: string, from: number, to: number, broken?: boolean }[]
 * }} board
 * @returns {{ id: string, net: string, padA: GerberPad, padB: GerberPad, segmentCount: number }[]}
 */
export function extractGerberTestConnections(board) {
	/** @type {Set<string>} */
	const assignedPadIds = new Set();
	/** @type {{ id: string, net: string, padA: GerberPad, padB: GerberPad, segmentCount: number }[]} */
	const connections = [];
	let netIdx = 1;

	for (const pad of board.gerberPads) {
		if (assignedPadIds.has(pad.id)) continue;
		const res = tracePadConnectivity(board, pad);
		for (const pid of res.connectedPadIds) {
			assignedPadIds.add(pid);
		}

		const groupPads = board.gerberPads.filter((p) => res.connectedPadIds.has(p.id));
		if (groupPads.length < 2) continue;

		const segCount = res.connectedRawTraces.length + res.connectedDemoTraces.length;
		// Chain consecutive pads in the net so every pad in the net is tested
		for (let i = 0; i < groupPads.length - 1; i++) {
			connections.push({
				id: `CONN-${connections.length + 1}`,
				net: pad.net || `NET_${netIdx}`,
				padA: groupPads[i],
				padB: groupPads[i + 1],
				segmentCount: segCount
			});
		}
		netIdx += 1;
	}

	return connections;
}
