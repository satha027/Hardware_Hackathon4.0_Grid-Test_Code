/**
 * Exact SolidWorks CAD assembly constants & kinematic limits for the GridTest 3D fixture.
 * All coordinates in millimeters inside SolidWorks assembly space (X right, Y horizontal stage, Z up).
 */

export const MACHINE = {
	LEAD_PITCH_MM: 20.0,
	STEPPER_RPM_DEFAULT: 15,
	STEPPER_RPM_MIN: 1,
	STEPPER_RPM_MAX: 25,
	SERVO_DEG_PER_SEC: 500, // MG90S ~0.12s / 60 deg
	Z_IDLE_MM: 52.0,
	Z_MIN_MM: 50.5,
	Z_MAX_MM: 110.0,
	Z_CONTACT_MM: 51.0, // Upper 8x8 male pins (zCarr - 17.4) touch clean lower PCB top (32.0 + 1.6 = 33.6)

	Y_CENTER_MM: 0.0,
	Y_MIN_MM: -12.0, // Left limit (bed front = -47.0, 110mm from end cap)
	Y_MAX_MM: 26.0, // Right limit (bed front = -9.0, 72mm from end cap)

	SERVO_MIN_DEG: -180,
	SERVO_MAX_DEG: 180,

	LIFT_MAX_MM: 30.0, // 07b magnetic quick-release vertical lift travel
	PLATE_THICKNESS_MM: 3.0, // Laser-cut 3mm sheet
	DUT_THICKNESS_MM: 1.6,
	DUT_HEADER_HEIGHT_MM: 0.0, // Clean downside PCB (no header mounted on downside)
	TESTER_HEADER_HEIGHT_MM: 9.0, // 2.5mm plastic shroud + 6.5mm 8x8 male pins pointing down on upper PCB
	CLAMP_SHOULDER_MM: 4.5, // 09_Universal_PCB_Clamp step location
	CLAMP_HEIGHT_MM: 3.6,

	// Stationary component coordinates in SolidWorks frame (mm)
	POS: {
		V_SCREW: [0, 0, 26.0],
		TOP_CAP: [0, 0, 135.0],
		TOP_BRG: [0, 0, 139.8],
		V_MOTOR: [0, 0, 24.0],

		H_SCREW: [80.0, -47.0, 17.0],
		H_MOTOR: [80.0, -52.0, 17.0],
		H_CAP: [80.0, 63.0, 6.0],
		H_BRG: [80.0, 67.8, 17.0],

		BED_X: 80.0,
		BED_Z: 17.0,
		PLATE_Z: 29.0,
		SERVO_Z_REL: 10.0, // relative to carriage (62 - 52)
		HOLDER_Z_REL: -6.8, // relative to carriage (45.2 - 52)
		TESTER_Z_REL: -1.6 // relative to holder (43.6 - 45.2)
	},

	// Magnet & diamond locating coordinates on 07a / 07b parting plane (relative to X=80, Y=0)
	MAGNET_XY: [
		[-18.0, -15.0],
		[18.0, 15.0]
	],
	PIN_XY: [
		[18.0, -15.0],
		[-18.0, 15.0]
	]
};

export const PCB_PRESETS = [
	{ id: '22x22', label: '22×22 Sq', w: 22, h: 22 },
	{ id: '30x30', label: '30×30 Sq', w: 30, h: 30 },
	{ id: '30x45', label: '30×45 Rect', w: 30, h: 45 },
	{ id: '45x50', label: '45×50 Std', w: 45, h: 50 },
	{ id: '50x50', label: '50×50 Max', w: 50, h: 50 }
];

export const PART_CATALOG = [
	{ code: '01', name: 'Base Motor & Column Frame', method: '3D Print (FDM)', qty: 1, file: '01_Base_Motor_Column_Frame.STL', sizeMm: '156 × 150 × 140' },
	{ code: '02', name: 'Quad Helical Lead Screw (Z)', method: '3D Print (FDM)', qty: 1, file: '02_Quad_Helical_Lead_Screw.STL', sizeMm: 'Ø15.6 × 119' },
	{ code: '03', name: 'Tester Carriage Arm', method: '3D Print (FDM)', qty: 1, file: '03_Tester_Carriage_Arm.STL', sizeMm: '119.9 × 42.7 × 22' },
	{ code: '04', name: 'Top Bearing Cap', method: '3D Print (FDM)', qty: 1, file: '04_Top_Bearing_Cap.STL', sizeMm: '42 × 40 × 10' },
	{ code: '05', name: 'Rotating PCB Holder', method: '3D Print (FDM)', qty: 1, file: '05_Rotating_PCB_Holder.STL', sizeMm: '52 × 57 × 6.3' },
	{ code: '06', name: 'Horizontal Lead Screw (Y)', method: '3D Print (FDM)', qty: 1, file: '06_Horizontal_Lead_Screw.STL', sizeMm: 'Ø15.6 × 120' },
	{ code: '07a', name: 'Magnetic Slider Base', method: '3D Print (FDM)', qty: 1, file: '07a_Magnetic_Slider_Base.STL', sizeMm: '50 × 24.3 × 37' },
	{ code: '07b', name: 'Removable PCB Plate (3mm)', method: 'Laser Cut (DXF)', qty: 1, file: '07b_Removable_PCB_Plate.STL', sizeMm: '72 × 70 × 3' },
	{ code: '08', name: 'Horizontal End Cap', method: '3D Print (FDM)', qty: 1, file: '08_Horizontal_End_Cap.STL', sizeMm: '64 × 10 × 22' },
	{ code: '09', name: 'Universal PCB Clamp', method: '3D Print (FDM)', qty: 4, file: '09_Universal_PCB_Clamp.STL', sizeMm: '30 × 10 × 3.6' },
	{ code: 'REF', name: '28BYJ-48 Stepper Motor', method: 'Actuator (Z / Y)', qty: 2, file: 'REF_28BYJ48_Motor.STL', sizeMm: '35.5 × 42 × 29' },
	{ code: 'REF', name: '685ZZ Ball Bearing', method: 'Hardware (5×11×5)', qty: 2, file: 'REF_685ZZ_Bearing.STL', sizeMm: 'Ø11 × 5' },
	{ code: 'REF', name: 'MG90S Metal Gear Servo', method: 'Rotary Head', qty: 1, file: 'REF_MG90S_Servo.STL', sizeMm: '32.2 × 12.2 × 31.5' },
	{ code: 'REF', name: 'Upper 8×8 Tester PCB', method: '2.54mm 64-Pin Bed', qty: 1, file: 'REF_PCB_Tester_45x50.STL', sizeMm: '45 × 50 × 10.6' },
	{ code: 'REF', name: 'Reference DUT PCB', method: 'Target Bare Board', qty: 1, file: 'REF_DUT_PCB.STL', sizeMm: '45 × 50 × 1.6' }
];
