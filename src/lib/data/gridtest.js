/**
 * GridTest domain data: 8x8 universal-grid (2.54 mm pitch, ~18x18 mm)
 * 64 channels driven by 3x Glyph ESP32-C6 + 3x I2C PCF8574 LCD-backpack expanders.
 */

/**
 * @typedef {Object} NetInfo
 * @property {string} name
 * @property {number[]} pins
 * @property {boolean} reachable
 * @property {string} [note]
 * @property {string} color
 */

/**
 * @typedef {Object} TraceSegment
 * @property {string} net
 * @property {number} from
 * @property {number} to
 * @property {boolean} [broken]
 */

/**
 * @typedef {Object} FaultInfo
 * @property {string} id
 * @property {'OPEN' | 'SHORT'} type
 * @property {string} netA
 * @property {string | null} netB
 * @property {number[]} pins
 * @property {string} detail
 */

/**
 * @typedef {Object} BoardPreset
 * @property {string} id
 * @property {string} name
 * @property {string} gerberBundle
 * @property {string[]} layers
 * @property {string} boardSizeMm
 * @property {number} totalNetsInGerber
 * @property {number} reachableNets
 * @property {number} scanTimeSec
 * @property {NetInfo[]} nets
 * @property {TraceSegment[]} traces
 * @property {FaultInfo[]} faults
 * @property {import('#lib/utils/gerberParser.js').GerberPad[]} gerberPads
 * @property {import('#lib/utils/gerberParser.js').DrillHole[]} drillHoles
 */

/**
 * @typedef {Object} BatchHistoryRow
 * @property {string} boardId
 * @property {string} presetId
 * @property {string} boardName
 * @property {string} gerberBundle
 * @property {string} timestamp
 * @property {number} coveragePct
 * @property {number} scanTimeSec
 * @property {number} opens
 * @property {number} shorts
 * @property {'PASS' | 'FAIL'} result
 * @property {'PASS_TRAY' | 'FAIL_TRAY'} tray
 */

export const GRID_SIZE = 8;
export const PITCH_MM = 2.54;
export const HALF_PITCH_MM = 1.27;

/**
 * Hardware node definitions matching the hackathon part list.
 */
export const HARDWARE_NODES = [
	{ id: 'C6-A', label: 'Glyph ESP32-C6 #1', role: 'Direct Pins 1–14 + I2C Master', ip: '192.168.4.11', rssi: -42, pins: 'P1–P14', status: 'online' },
	{ id: 'C6-B', label: 'Glyph ESP32-C6 #2', role: 'Direct Pins 15–28 + Limit/Servo', ip: '192.168.4.12', rssi: -45, pins: 'P15–P28', status: 'online' },
	{ id: 'C6-C', label: 'Glyph ESP32-C6 #3', role: 'Direct Pins 29–40 + LEDs/Buzzer', ip: '192.168.4.13', rssi: -44, pins: 'P29–P40', status: 'online' },
	{ id: 'I2C-1', label: 'PCF8574 Expander 0x27', role: 'LCD Backpack I/O (8 ch)', ip: 'I2C @ 400kHz', rssi: null, pins: 'P41–P48', status: 'online' },
	{ id: 'I2C-2', label: 'PCF8574 Expander 0x26', role: 'LCD Backpack I/O (8 ch)', ip: 'I2C @ 400kHz', rssi: null, pins: 'P49–P56', status: 'online' },
	{ id: 'I2C-3', label: 'PCF8574 Expander 0x25', role: 'LCD Backpack I/O (8 ch)', ip: 'I2C @ 400kHz', rssi: null, pins: 'P57–P64', status: 'online' }
];

/**
 * Returns the hardware channel owner for pin 1..64.
 * @param {number} pinNumber
 * @returns {{ node: string, ch: string, resistor: string }}
 */
export function getPinHardwareSource(pinNumber) {
	if (pinNumber <= 14) return { node: 'C6-A', ch: `GPIO${pinNumber + 1}`, resistor: '2.2 kΩ' };
	if (pinNumber <= 28) return { node: 'C6-B', ch: `GPIO${pinNumber - 13}`, resistor: '2.2 kΩ' };
	if (pinNumber <= 40) return { node: 'C6-C', ch: `GPIO${pinNumber - 27}`, resistor: '2.2 kΩ' };
	if (pinNumber <= 48) return { node: 'I2C-1 (0x27)', ch: `P${pinNumber - 41}`, resistor: '2.2 kΩ' };
	if (pinNumber <= 56) return { node: 'I2C-2 (0x26)', ch: `P${pinNumber - 49}`, resistor: '2.2 kΩ' };
	return { node: 'I2C-3 (0x25)', ch: `P${pinNumber - 57}`, resistor: '2.2 kΩ' };
}

/**
 * @param {number} pinNumber
 * @returns {{ row: number, col: number, label: string }}
 */
export function pinToCoord(pinNumber) {
	const idx = pinNumber - 1;
	const row = Math.floor(idx / GRID_SIZE) + 1;
	const col = (idx % GRID_SIZE) + 1;
	return { row, col, label: `R${row}C${col}` };
}

/**
 * Convert pin 1..64 to physical millimeter coordinates on the 18x18 mm bed.
 * @param {number} pinNumber
 * @returns {{ xMm: number, yMm: number }}
 */
export function pinToMm(pinNumber) {
	const { row, col } = pinToCoord(pinNumber);
	return {
		xMm: Number((0.11 + (col - 1) * PITCH_MM).toFixed(2)),
		yMm: Number((0.11 + (row - 1) * PITCH_MM).toFixed(2))
	};
}

/**
 * Generate Gerber pad & drill geometry from netlist + optional off-grid pads.
 * @param {NetInfo[]} nets
 * @param {import('#lib/utils/gerberParser.js').GerberPad[]} [extraOffGridPads]
 * @returns {{ gerberPads: import('#lib/utils/gerberParser.js').GerberPad[], drillHoles: import('#lib/utils/gerberParser.js').DrillHole[] }}
 */
function buildGerberGeometry(nets, extraOffGridPads = []) {
	/** @type {import('#lib/utils/gerberParser.js').GerberPad[]} */
	const gerberPads = [];
	/** @type {import('#lib/utils/gerberParser.js').DrillHole[]} */
	const drillHoles = [];

	for (const net of nets) {
		for (const p of net.pins) {
			const { xMm, yMm } = pinToMm(p);
			const isPower = net.name.includes('VCC') || net.name.includes('VIN') || net.name === 'GND';
			gerberPads.push({
				id: `PAD-${net.name}-P${p}`,
				xMm,
				yMm,
				wMm: isPower ? 1.65 : 1.45,
				hMm: isPower ? 1.65 : 1.45,
				shape: isPower ? 'rect' : 'circle',
				net: net.name,
				pin: p,
				plated: true
			});
			drillHoles.push({ xMm, yMm, diaMm: 0.75 });
		}
	}

	for (const extra of extraOffGridPads) {
		gerberPads.push(extra);
		if (extra.plated) {
			drillHoles.push({ xMm: extra.xMm, yMm: extra.yMm, diaMm: 0.5 });
		}
	}

	return { gerberPads, drillHoles };
}

/**
 * Demo board presets matching the 4 demo scenarios in the GridTest specification.
 * @type {BoardPreset[]}
 */
export const DEMO_BOARDS = [
	(() => {
		/** @type {NetInfo[]} */
		const nets = [
			{ name: 'NET_1_VIOLET', pins: [9, 59], reachable: true, note: 'R2C1 (U3:MI) ↔ R8C3 (U2:D15)', color: '#7C3AED' },
			{ name: 'NET_2_DIAG', pins: [57, 14], reachable: true, note: 'R8C1 (U2:D14) ↔ R2C6 (U3:D8)', color: '#0F172A' },
			{ name: 'NET_3_LOWER_R', pins: [45, 64], reachable: true, note: 'R6C5 (U1:RX) ↔ R8C8 (U2:MI)', color: '#16A34A' },
			{ name: 'NET_4_OUTER_R', pins: [48, 4], reachable: true, note: 'R6C8 (U1:D7) ↔ R1C4 (H3:d5)', color: '#15803D' },
			{ name: 'NET_5_VERT', pins: [19, 27], reachable: true, note: 'R3C3 (U3:D14) ↔ R4C3 (H1:d6)', color: '#DC2626' }
		];
		const geom = buildGerberGeometry(nets);
		return {
			id: 'perfboard-live',
			name: 'Perfboard Test (5 Nets · Real Board)',
			gerberBundle: 'perfboard_45x50_manual_8x8',
			layers: ['F.Cu', 'B.Cu', 'PTH.drl'],
			boardSizeMm: '45.5 × 50.4 mm',
			totalNetsInGerber: 5,
			reachableNets: 5,
			scanTimeSec: 1.32,
			nets,
			traces: [
				{ net: 'NET_1_VIOLET', from: 9, to: 59 },
				{ net: 'NET_2_DIAG', from: 57, to: 14 },
				{ net: 'NET_3_LOWER_R', from: 45, to: 64 },
				{ net: 'NET_4_OUTER_R', from: 48, to: 4 },
				{ net: 'NET_5_VERT', from: 19, to: 27 }
			],
			faults: [],
			...geom
		};
	})(),
	(() => {
		/** @type {NetInfo[]} */
		const nets = [
			{ name: 'VCC_3V3', pins: [10, 11, 14, 22], reachable: true, color: '#16A34A' },
			{ name: 'GND', pins: [1, 9, 17, 25, 29, 37], reachable: true, color: '#0F172A' },
			{ name: 'SDA_I2C', pins: [19, 28, 36], reachable: true, color: '#15803D' },
			{ name: 'SCL_I2C', pins: [20, 27, 35], reachable: true, color: '#15803D' },
			{ name: 'INT_DRDY', pins: [43, 51], reachable: true, color: '#16A34A' },
			{ name: 'ADDR_SEL', pins: [44, 52], reachable: true, color: '#16A34A' },
			{ name: 'LED_STAT', pins: [59, 60], reachable: true, color: '#16A34A' },
			{ name: 'NC_TEST_PAD', pins: [], reachable: false, note: 'Off-grid 1.27 mm pad', color: '#94A3B8' }
		];
		const geom = buildGerberGeometry(nets, [
			{ id: 'PAD-NC-1', xMm: 11.54, yMm: 14.08, wMm: 1.15, hMm: 1.15, shape: 'obround', net: 'NC_TEST_PAD', pin: null, plated: false },
			{ id: 'PAD-NC-2', xMm: 14.08, yMm: 14.08, wMm: 1.15, hMm: 1.15, shape: 'obround', net: 'NC_TEST_PAD', pin: null, plated: false }
		]);
		return {
			id: 'demo-good',
			name: 'Demo 1: I2C Sensor Carrier (Good)',
			gerberBundle: 'sensor_carrier_revA_gerbers.zip',
			layers: ['F.Cu', 'B.Cu', 'Edge.Cuts', 'PTH.drl'],
			boardSizeMm: '18.0 × 18.0 mm',
			totalNetsInGerber: 8,
			reachableNets: 7,
			scanTimeSec: 1.38,
			nets,
			traces: [
				{ net: 'VCC_3V3', from: 10, to: 11 },
				{ net: 'VCC_3V3', from: 11, to: 14 },
				{ net: 'VCC_3V3', from: 14, to: 22 },
				{ net: 'GND', from: 1, to: 9 },
				{ net: 'GND', from: 9, to: 17 },
				{ net: 'GND', from: 17, to: 25 },
				{ net: 'GND', from: 25, to: 29 },
				{ net: 'GND', from: 29, to: 37 },
				{ net: 'SDA_I2C', from: 19, to: 28 },
				{ net: 'SDA_I2C', from: 28, to: 36 },
				{ net: 'SCL_I2C', from: 20, to: 27 },
				{ net: 'SCL_I2C', from: 27, to: 35 },
				{ net: 'INT_DRDY', from: 43, to: 51 },
				{ net: 'ADDR_SEL', from: 44, to: 52 },
				{ net: 'LED_STAT', from: 59, to: 60 }
			],
			faults: [],
			...geom
		};
	})(),
	(() => {
		/** @type {NetInfo[]} */
		const nets = [
			{ name: 'VCC_3V3', pins: [10, 11, 14, 22], reachable: true, color: '#16A34A' },
			{ name: 'GND', pins: [1, 9, 17, 25, 29, 37], reachable: true, color: '#0F172A' },
			{ name: 'SDA_I2C', pins: [19, 28, 36], reachable: true, color: '#15803D' },
			{ name: 'SCL_I2C', pins: [20, 27, 35], reachable: true, color: '#15803D' },
			{ name: 'INT_DRDY', pins: [43, 51], reachable: true, color: '#16A34A' },
			{ name: 'ADDR_SEL', pins: [44, 52], reachable: true, color: '#16A34A' },
			{ name: 'LED_STAT', pins: [59, 60], reachable: true, color: '#16A34A' },
			{ name: 'NC_TEST_PAD', pins: [], reachable: false, note: 'Off-grid 1.27 mm pad', color: '#94A3B8' }
		];
		const geom = buildGerberGeometry(nets, [
			{ id: 'PAD-NC-1', xMm: 11.54, yMm: 14.08, wMm: 1.15, hMm: 1.15, shape: 'obround', net: 'NC_TEST_PAD', pin: null, plated: false }
		]);
		return {
			id: 'demo-open',
			name: 'Demo 2: Cut Trace (Open Fault)',
			gerberBundle: 'sensor_carrier_revA_cut.zip',
			layers: ['F.Cu', 'B.Cu', 'Edge.Cuts', 'PTH.drl'],
			boardSizeMm: '18.0 × 18.0 mm',
			totalNetsInGerber: 8,
			reachableNets: 7,
			scanTimeSec: 1.41,
			nets,
			traces: [
				{ net: 'VCC_3V3', from: 10, to: 11 },
				{ net: 'VCC_3V3', from: 11, to: 14, broken: true },
				{ net: 'VCC_3V3', from: 14, to: 22 },
				{ net: 'GND', from: 1, to: 9 },
				{ net: 'GND', from: 9, to: 17 },
				{ net: 'GND', from: 17, to: 25 },
				{ net: 'GND', from: 25, to: 29 },
				{ net: 'GND', from: 29, to: 37 },
				{ net: 'SDA_I2C', from: 19, to: 28 },
				{ net: 'SDA_I2C', from: 28, to: 36 },
				{ net: 'SCL_I2C', from: 20, to: 27 },
				{ net: 'SCL_I2C', from: 27, to: 35 },
				{ net: 'INT_DRDY', from: 43, to: 51 },
				{ net: 'ADDR_SEL', from: 44, to: 52 },
				{ net: 'LED_STAT', from: 59, to: 60 }
			],
			faults: [
				{
					id: 'FLT-OPEN-01',
					type: 'OPEN',
					netA: 'VCC_3V3',
					netB: null,
					pins: [11, 14],
					detail: 'Expected continuity between R2C3 (P11) and R2C6 (P14) not detected (> 4.7 kΩ).'
				}
			],
			...geom
		};
	})(),
	(() => {
		/** @type {NetInfo[]} */
		const nets = [
			{ name: 'VCC_3V3', pins: [10, 11, 14, 22], reachable: true, color: '#16A34A' },
			{ name: 'GND', pins: [1, 9, 17, 25, 29, 37], reachable: true, color: '#0F172A' },
			{ name: 'SDA_I2C', pins: [19, 28, 36], reachable: true, color: '#15803D' },
			{ name: 'SCL_I2C', pins: [20, 27, 35], reachable: true, color: '#15803D' },
			{ name: 'INT_DRDY', pins: [43, 51], reachable: true, color: '#16A34A' },
			{ name: 'ADDR_SEL', pins: [44, 52], reachable: true, color: '#16A34A' },
			{ name: 'LED_STAT', pins: [59, 60], reachable: true, color: '#16A34A' },
			{ name: 'NC_TEST_PAD', pins: [], reachable: false, note: 'Off-grid 1.27 mm pad', color: '#94A3B8' }
		];
		const geom = buildGerberGeometry(nets, [
			{ id: 'PAD-NC-1', xMm: 11.54, yMm: 14.08, wMm: 1.15, hMm: 1.15, shape: 'obround', net: 'NC_TEST_PAD', pin: null, plated: false }
		]);
		return {
			id: 'demo-short',
			name: 'Demo 3: Solder Bridge (Short Fault)',
			gerberBundle: 'sensor_carrier_revA_bridge.zip',
			layers: ['F.Cu', 'B.Cu', 'Edge.Cuts', 'PTH.drl'],
			boardSizeMm: '18.0 × 18.0 mm',
			totalNetsInGerber: 8,
			reachableNets: 7,
			scanTimeSec: 1.44,
			nets,
			traces: [
				{ net: 'VCC_3V3', from: 10, to: 11 },
				{ net: 'VCC_3V3', from: 11, to: 14 },
				{ net: 'VCC_3V3', from: 14, to: 22 },
				{ net: 'GND', from: 1, to: 9 },
				{ net: 'GND', from: 9, to: 17 },
				{ net: 'GND', from: 17, to: 25 },
				{ net: 'GND', from: 25, to: 29 },
				{ net: 'GND', from: 29, to: 37 },
				{ net: 'SDA_I2C', from: 19, to: 28 },
				{ net: 'SDA_I2C', from: 28, to: 36 },
				{ net: 'SCL_I2C', from: 20, to: 27 },
				{ net: 'SCL_I2C', from: 27, to: 35 },
				{ net: 'INT_DRDY', from: 43, to: 51 },
				{ net: 'ADDR_SEL', from: 44, to: 52 },
				{ net: 'LED_STAT', from: 59, to: 60 }
			],
			faults: [
				{
					id: 'FLT-SHORT-01',
					type: 'SHORT',
					netA: 'SDA_I2C',
					netB: 'GND',
					pins: [28, 29],
					detail: 'Unexpected LOW follow between R4C4 (P28, SDA_I2C) and R4C5 (P29, GND).'
				}
			],
			...geom
		};
	})(),
	(() => {
		/** @type {NetInfo[]} */
		const nets = [
			{ name: 'VIN_5V', pins: [2, 3, 4], reachable: true, color: '#16A34A' },
			{ name: 'GND', pins: [1, 8, 57, 64], reachable: true, color: '#0F172A' },
			{ name: 'SPI_MOSI', pins: [12, 20, 28], reachable: true, color: '#15803D' },
			{ name: 'SPI_MISO', pins: [13, 21, 29], reachable: true, color: '#15803D' },
			{ name: 'SPI_SCK', pins: [14, 22, 30], reachable: true, color: '#15803D' },
			{ name: 'SPI_CS', pins: [38, 46], reachable: true, color: '#16A34A' },
			{ name: 'DIO0_IRQ', pins: [47, 55], reachable: true, color: '#16A34A' },
			{ name: 'RST_N', pins: [50, 58], reachable: true, color: '#16A34A' },
			{ name: 'ANT_RF_SHIELD', pins: [], reachable: false, note: 'Reached on +1.27 mm shift pass', color: '#94A3B8' }
		];
		const geom = buildGerberGeometry(nets, [
			{ id: 'PAD-RF-1', xMm: 14.08, yMm: 3.92, wMm: 1.5, hMm: 1.1, shape: 'rect', net: 'ANT_RF_SHIELD', pin: null, plated: true },
			{ id: 'PAD-RF-2', xMm: 16.62, yMm: 3.92, wMm: 1.5, hMm: 1.1, shape: 'rect', net: 'ANT_RF_SHIELD', pin: null, plated: true }
		]);
		return {
			id: 'demo-custom',
			name: 'Demo 4: LoRa Feather Adapter (New Gerber)',
			gerberBundle: 'lora_adapter_v2_gerbers.zip',
			layers: ['F.Cu', 'B.Cu', 'Edge.Cuts', 'PTH.drl'],
			boardSizeMm: '18.0 × 18.0 mm',
			totalNetsInGerber: 9,
			reachableNets: 8,
			scanTimeSec: 1.36,
			nets,
			traces: [
				{ net: 'VIN_5V', from: 2, to: 3 },
				{ net: 'VIN_5V', from: 3, to: 4 },
				{ net: 'GND', from: 1, to: 8 },
				{ net: 'GND', from: 57, to: 64 },
				{ net: 'SPI_MOSI', from: 12, to: 20 },
				{ net: 'SPI_MOSI', from: 20, to: 28 },
				{ net: 'SPI_MISO', from: 13, to: 21 },
				{ net: 'SPI_MISO', from: 21, to: 29 },
				{ net: 'SPI_SCK', from: 14, to: 22 },
				{ net: 'SPI_SCK', from: 22, to: 30 },
				{ net: 'SPI_CS', from: 38, to: 46 },
				{ net: 'DIO0_IRQ', from: 47, to: 55 },
				{ net: 'RST_N', from: 50, to: 58 }
			],
			faults: [],
			...geom
		};
	})()
];

/** @type {BatchHistoryRow[]} */
export const INITIAL_BATCH_HISTORY = [
	{
		boardId: 'GT-2026-0418',
		presetId: 'demo-good',
		boardName: 'I2C Sensor Carrier (Rev A)',
		gerberBundle: 'sensor_carrier_revA_gerbers.zip',
		timestamp: '12:41:09',
		coveragePct: 87.5,
		scanTimeSec: 1.38,
		opens: 0,
		shorts: 0,
		result: 'PASS',
		tray: 'PASS_TRAY'
	},
	{
		boardId: 'GT-2026-0417',
		presetId: 'demo-short',
		boardName: 'I2C Sensor Carrier (Rev A)',
		gerberBundle: 'sensor_carrier_revA_bridge.zip',
		timestamp: '12:38:52',
		coveragePct: 87.5,
		scanTimeSec: 1.44,
		opens: 0,
		shorts: 1,
		result: 'FAIL',
		tray: 'FAIL_TRAY'
	},
	{
		boardId: 'GT-2026-0416',
		presetId: 'demo-open',
		boardName: 'I2C Sensor Carrier (Rev A)',
		gerberBundle: 'sensor_carrier_revA_cut.zip',
		timestamp: '12:35:14',
		coveragePct: 87.5,
		scanTimeSec: 1.41,
		opens: 1,
		shorts: 0,
		result: 'FAIL',
		tray: 'FAIL_TRAY'
	},
	{
		boardId: 'GT-2026-0415',
		presetId: 'demo-custom',
		boardName: 'LoRa Feather Adapter (v2)',
		gerberBundle: 'lora_adapter_v2_gerbers.zip',
		timestamp: '12:29:40',
		coveragePct: 88.9,
		scanTimeSec: 1.36,
		opens: 0,
		shorts: 0,
		result: 'PASS',
		tray: 'PASS_TRAY'
	}
];
