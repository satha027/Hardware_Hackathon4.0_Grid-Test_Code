/**
 * Exact 8x8 Matrix Pin Map — single source of truth from `8x8_notes_table.md` + `Schematic4`.
 *
 * PCF8574 backpack addresses (A0/A1/A2 pulled HIGH by default; shorted to GND = 0):
 *   - expander 0: 0x27 (H3, none shorted)   [or 0x3F if PCF8574A]
 *   - expander 1: 0x26 (H1, A0 shorted)     [or 0x3E if PCF8574A]
 *   - expander 2: 0x25 (H2, A1 shorted)     [or 0x3D if PCF8574A]
 *
 * Standard 16x2 LCD PCF8574 bit mapping (P3 backlight unused on all 3):
 *   P0 = rs, P1 = rw, P2 = en, P4 = d4, P5 = d5, P6 = d6, P7 = d7
 */

/**
 * @typedef {Object} MatrixPinEntry
 * @property {number} pin            1..64
 * @property {number} row            1..8
 * @property {number} col            1..8
 * @property {string} coord          R1C1..R8C8
 * @property {string} raw            Label from 8x8_notes_table.md
 * @property {string} ownerLabel     Human-readable hardware pin (e.g. "U1:RX", "H3:d5")
 * @property {1 | 2 | 3} boardId     Owning Glyph-C6 board (I2C expanders live on U2)
 * @property {'gpio' | 'i2c'} kind
 * @property {number} [hwPin]        Logical probe pin number used in DRIVE_LOW (U1/U2/U3)
 * @property {number} [readBit]      Bit index in board READ_ALL `bits` mask
 * @property {0 | 1 | 2} [expander]  Index in U2 PCF_ADDRS ({0:0x27/H3, 1:0x26/H1, 2:0x25/H2})
 * @property {string} [expanderAddr] Default 7-bit hex addr string
 * @property {number} [i2cBit]       Bit 0..7 on that PCF8574 (P0..P7)
 * @property {number} [combinedI2cBit] Bit index 0..23 in U2 READ_ALL `i2c_bits`
 */

const RAW_GRID = [
	['2rs', '3d7', '3d6', '3d5', '3d4', '3en', '3rw', '3rs'],
	['3gmiso', '3grx', '3gtx', '3gscl', '3gsda', '3gd8', '3gd7', '3gd6'],
	['3gd9', '3gd15', '3gd14', '3gd18', '3gd19', '3gd20', '3gsck', '3gmosi'],
	['1gscl', '1d7', '1d6', '1d5', '1d4', '1en', '1rw', '1rs'],
	['1gd6', '1gsda', '2d7', '2d6', '2d5', '2d4', '2en', '2rw'],
	['1gd9', '1gd19', '1gmosi', '1gmiso', '1grx', '1gtx', '1gd8', '1gd7'],
	['2gd9', '2gd8', '2gd7', '2gd6', '2ga0', '2ga1', '2ga2', '2ga3'],
	['2gd14', '2grx', '2gd15', '2gd18', '2gd20', '2gsck', '2gmosi', '2gmiso']
];

/** Exact probe order in static/firmware/u1_carrier/src/main.c (U1_PROBES) */
const U1_MAP = {
	d8: { hwPin: 1, readBit: 0, label: 'U1:D8' },
	d7: { hwPin: 2, readBit: 1, label: 'U1:D7' },
	d6: { hwPin: 3, readBit: 2, label: 'U1:D6' },
	sda: { hwPin: 4, readBit: 3, label: 'U1:SDA' },
	scl: { hwPin: 5, readBit: 4, label: 'U1:SCL' },
	d9: { hwPin: 6, readBit: 5, label: 'U1:D9' },
	d19: { hwPin: 7, readBit: 6, label: 'U1:D19' },
	mosi: { hwPin: 10, readBit: 7, label: 'U1:MO' },
	miso: { hwPin: 11, readBit: 8, label: 'U1:MI' },
	rx: { hwPin: 12, readBit: 9, label: 'U1:RX' },
	tx: { hwPin: 13, readBit: 10, label: 'U1:TX' }
};

/** Exact probe order in static/firmware/u2_i2c_servo/src/main.c (U2_PROBES) */
const U2_MAP = {
	d8: { hwPin: 34, readBit: 0, label: 'U2:D8' },
	d7: { hwPin: 35, readBit: 1, label: 'U2:D7' },
	d6: { hwPin: 36, readBit: 2, label: 'U2:D6' },
	a0: { hwPin: 37, readBit: 3, label: 'U2:A0' },
	a1: { hwPin: 38, readBit: 4, label: 'U2:A1' },
	a2: { hwPin: 39, readBit: 5, label: 'U2:A2' },
	a3: { hwPin: 40, readBit: 6, label: 'U2:A3' },
	d9: { hwPin: 43, readBit: 7, label: 'U2:D9' },
	d14: { hwPin: 44, readBit: 8, label: 'U2:D14' },
	d15: { hwPin: 45, readBit: 9, label: 'U2:D15' },
	d18: { hwPin: 46, readBit: 10, label: 'U2:D18' },
	d20: { hwPin: 48, readBit: 11, label: 'U2:D20' },
	sck: { hwPin: 49, readBit: 12, label: 'U2:SCK' },
	mosi: { hwPin: 50, readBit: 13, label: 'U2:MO' },
	miso: { hwPin: 51, readBit: 14, label: 'U2:MI' },
	rx: { hwPin: 52, readBit: 15, label: 'U2:RX' },
	tx: { hwPin: 53, readBit: 16, label: 'U2:TX' }
};

/** Exact probe order in static/firmware/u3_matrix/src/main.c (U3_PROBES) */
const U3_MAP = {
	d8: { hwPin: 14, readBit: 0, label: 'U3:D8' },
	d7: { hwPin: 15, readBit: 1, label: 'U3:D7' },
	d6: { hwPin: 16, readBit: 2, label: 'U3:D6' },
	sda: { hwPin: 21, readBit: 3, label: 'U3:SDA' },
	scl: { hwPin: 22, readBit: 4, label: 'U3:SCL' },
	d9: { hwPin: 23, readBit: 5, label: 'U3:D9' },
	d14: { hwPin: 24, readBit: 6, label: 'U3:D14' },
	d15: { hwPin: 25, readBit: 7, label: 'U3:D15' },
	d18: { hwPin: 26, readBit: 8, label: 'U3:D18' },
	d19: { hwPin: 27, readBit: 9, label: 'U3:D19' },
	d20: { hwPin: 28, readBit: 10, label: 'U3:D20' },
	sck: { hwPin: 29, readBit: 11, label: 'U3:SCK' },
	mosi: { hwPin: 30, readBit: 12, label: 'U3:MO' },
	miso: { hwPin: 31, readBit: 13, label: 'U3:MI' },
	rx: { hwPin: 32, readBit: 14, label: 'U3:RX' },
	tx: { hwPin: 33, readBit: 15, label: 'U3:TX' }
};

/** Standard 16x2 LCD PCF8574 port bits (P3 backlight unused) */
/** @type {Record<string, number>} */
const LCD_BIT = { rs: 0, rw: 1, en: 2, d4: 4, d5: 5, d6: 6, d7: 7 };

/** Match PCF_ADDRS[3] = {0x27, 0x26, 0x25} in u2_i2c_servo/src/main.c */
/** @type {Record<string, { expander: 0 | 1 | 2, addr: string, name: string }>} */
const EXPANDER_INFO = {
	'1': { expander: 1, addr: '0x26', name: 'H1' }, // A0 shorted
	'2': { expander: 2, addr: '0x25', name: 'H2' }, // A1 shorted
	'3': { expander: 0, addr: '0x27', name: 'H3' }  // none shorted
};

/** @type {MatrixPinEntry[]} */
export const MATRIX_PINS = [];

for (let r = 0; r < 8; r++) {
	for (let c = 0; c < 8; c++) {
		const raw = RAW_GRID[r][c];
		const pin = r * 8 + c + 1;
		const row = r + 1;
		const col = c + 1;
		const coord = `R${row}C${col}`;

		const gm = raw.match(/^([123])g(.+)$/);
		if (gm) {
			const b = /** @type {1 | 2 | 3} */ (Number(gm[1]));
			const sig = gm[2];
			const table = /** @type {Record<string, { hwPin: number, readBit: number, label: string }>} */ (
				b === 1 ? U1_MAP : b === 2 ? U2_MAP : U3_MAP
			);
			const info = table[sig];
			MATRIX_PINS.push({
				pin,
				row,
				col,
				coord,
				raw,
				ownerLabel: info?.label ?? `U${b}:${sig}`,
				boardId: b,
				kind: 'gpio',
				hwPin: info?.hwPin,
				readBit: info?.readBit
			});
			continue;
		}

		const im = raw.match(/^([123])(rs|rw|en|d4|d5|d6|d7)$/);
		if (im) {
			const exp = EXPANDER_INFO[im[1]];
			const sig = im[2];
			const i2cBit = LCD_BIT[sig];
			MATRIX_PINS.push({
				pin,
				row,
				col,
				coord,
				raw,
				ownerLabel: `${exp.name}:${sig}`,
				boardId: 2,
				kind: 'i2c',
				expander: exp.expander,
				expanderAddr: exp.addr,
				i2cBit,
				combinedI2cBit: exp.expander * 8 + i2cBit
			});
			continue;
		}

		throw new Error(`Unmapped 8x8 matrix cell ${coord}: ${raw}`);
	}
}

/** @type {Map<number, MatrixPinEntry>} */
export const MATRIX_PIN_BY_NUM = new Map(MATRIX_PINS.map((m) => [m.pin, m]));

/**
 * Look up a matrix entry by 1-indexed pin number (1..64).
 * @param {number} pin
 * @returns {MatrixPinEntry | undefined}
 */
export function getMatrixPin(pin) {
	return MATRIX_PIN_BY_NUM.get(pin);
}
