/**
 * U2 · Glyph-C6 #2 — MG90S Servo (GPIO19), 3x I2C LCD Backpacks (H1/H2/H3 on SDA=4, SCL=5) & 17 Probes
 */
#include <stdio.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/ledc.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "gridtest_common.h"

static const char *TAG = "u2_i2c_servo";

// U2 Direct Probe Channels (17 pins via 2.2k resistors)
static const gridtest_probe_map_t U2_PROBES[] = {
    {34, GPIO_NUM_8},  {35, GPIO_NUM_7},  {36, GPIO_NUM_6},
    {37, GPIO_NUM_0},  {38, GPIO_NUM_1},  {39, GPIO_NUM_2},  {40, GPIO_NUM_3},
    {43, GPIO_NUM_9},  {44, GPIO_NUM_14}, {45, GPIO_NUM_15}, {46, GPIO_NUM_18},
    {48, GPIO_NUM_20}, {49, GPIO_NUM_21}, {50, GPIO_NUM_22}, {51, GPIO_NUM_23},
    {52, GPIO_NUM_17}, {53, GPIO_NUM_16}
};
#define U2_PROBE_COUNT (sizeof(U2_PROBES) / sizeof(U2_PROBES[0]))

// Servo & Shared I2C Bus on U2
#define PIN_SERVO_SIG  GPIO_NUM_19
#define PIN_I2C_SDA    GPIO_NUM_4
#define PIN_I2C_SCL    GPIO_NUM_5

static i2c_master_bus_handle_t s_i2c_bus = NULL;
static const uint8_t PCF_ADDRS[3] = {0x27, 0x26, 0x25};     // H3, H1 (A0), H2 (A1)
static const uint8_t PCF_ALT_ADDRS[3] = {0x3F, 0x3E, 0x3D}; // PCF8574A equivalents
static uint8_t s_pcf_actual[3] = {0x27, 0x26, 0x25};
static i2c_master_dev_handle_t s_pcf_devs[3] = {NULL, NULL, NULL};
static bool s_pcf_present[3] = {false, false, false};

static void servo_init(void) {
    ledc_timer_config_t timer_cfg = {
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .duty_resolution = LEDC_TIMER_14_BIT,
        .timer_num = LEDC_TIMER_0,
        .freq_hz = 50,
        .clk_cfg = LEDC_AUTO_CLK
    };
    ledc_timer_config(&timer_cfg);

    ledc_channel_config_t ch_cfg = {
        .gpio_num = PIN_SERVO_SIG,
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .channel = LEDC_CHANNEL_0,
        .timer_sel = LEDC_TIMER_0,
        .duty = 0,
        .hpoint = 0
    };
    ledc_channel_config(&ch_cfg);
}

static void servo_set_angle(int deg) {
    if (deg < -90) deg = -90;
    if (deg > 90) deg = 90;
    // Map -90..+90 deg -> 500..2500 us (20000 us period, 14-bit = 16384 ticks)
    int pulse_us = 1500 + (deg * 1000) / 90;
    uint32_t duty = (uint32_t)((pulse_us * 16384) / 20000);
    ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0, duty);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0);
}

static void i2c_probe_expanders(void) {
    if (!s_i2c_bus) return;
    for (int i = 0; i < 3; i++) {
        if (s_pcf_present[i] && s_pcf_devs[i]) {
            if (i2c_master_probe(s_i2c_bus, s_pcf_actual[i], 30) == ESP_OK) continue;
            i2c_master_bus_rm_device(s_pcf_devs[i]);
            s_pcf_devs[i] = NULL;
            s_pcf_present[i] = false;
        }
        uint8_t candidates[2] = {PCF_ADDRS[i], PCF_ALT_ADDRS[i]};
        for (int c = 0; c < 2; c++) {
            uint8_t addr = candidates[c];
            if (i2c_master_probe(s_i2c_bus, addr, 50) == ESP_OK) {
                i2c_device_config_t dev_cfg = {
                    .dev_addr_length = I2C_ADDR_BIT_LEN_7,
                    .device_address = addr,
                    .scl_speed_hz = 100000
                };
                if (i2c_master_bus_add_device(s_i2c_bus, &dev_cfg, &s_pcf_devs[i]) == ESP_OK) {
                    uint8_t idle = 0xFF; // All quasi-inputs HIGH (safe pull-up)
                    i2c_master_transmit(s_pcf_devs[i], &idle, 1, 50);
                    s_pcf_actual[i] = addr;
                    s_pcf_present[i] = true;
                    ESP_LOGI(TAG, "Detected PCF8574 expander idx=%d at 0x%02X", i, addr);
                    break;
                }
            }
        }
    }
}

static void i2c_send_scan_report(void) {
    i2c_probe_expanders();
    char resp[256];
    snprintf(resp, sizeof(resp),
        "{\"type\":\"I2C_SCAN\",\"board_id\":2,\"expanders\":["
        "{\"idx\":0,\"name\":\"H3\",\"addr\":\"0x%02X\",\"ok\":%s},"
        "{\"idx\":1,\"name\":\"H1\",\"addr\":\"0x%02X\",\"ok\":%s},"
        "{\"idx\":2,\"name\":\"H2\",\"addr\":\"0x%02X\",\"ok\":%s}"
        "]}\n",
        s_pcf_actual[0], s_pcf_present[0] ? "true" : "false",
        s_pcf_actual[1], s_pcf_present[1] ? "true" : "false",
        s_pcf_actual[2], s_pcf_present[2] ? "true" : "false");
    gridtest_net_send(resp);
}

static void i2c_expanders_init(void) {
    i2c_master_bus_config_t bus_cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = PIN_I2C_SDA,
        .scl_io_num = PIN_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true
    };
    if (i2c_new_master_bus(&bus_cfg, &s_i2c_bus) != ESP_OK) return;
    i2c_probe_expanders();
}

static uint32_t i2c_expanders_read_all(void) {
    uint32_t combined = 0;
    for (int i = 0; i < 3; i++) {
        if (!s_pcf_present[i] || !s_pcf_devs[i]) continue;
        uint8_t val = 0xFF;
        if (i2c_master_receive(s_pcf_devs[i], &val, 1, 30) == ESP_OK) {
            // Invert so bit == 1 means pulled LOW
            combined |= ((uint32_t)(~val & 0xFF)) << (i * 8);
        }
    }
    return combined;
}

static void i2c_expanders_release_all(void) {
    uint8_t idle = 0xFF;
    for (int i = 0; i < 3; i++) {
        if (s_pcf_present[i] && s_pcf_devs[i]) {
            i2c_master_transmit(s_pcf_devs[i], &idle, 1, 30);
        }
    }
}

static void on_server_cmd(const char *json_line) {
    char c[32] = "";
    if (!gridtest_json_str(json_line, "cmd", c, sizeof(c))) return;

    if (strcmp(c, "DRIVE_LOW") == 0) {
        int pin = 0;
        if (gridtest_json_int(json_line, "pin", &pin)) {
            i2c_expanders_release_all();
            bool ok = gridtest_probes_drive_low(U2_PROBES, U2_PROBE_COUNT, pin);
            char resp[96];
            snprintf(resp, sizeof(resp), "{\"type\":\"ACK\",\"board_id\":2,\"cmd\":\"DRIVE_LOW\",\"pin\":%d,\"ok\":%s}\n", pin, ok ? "true" : "false");
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "I2C_DRIVE") == 0) {
        int exp_idx = -1, bit = -1;
        gridtest_json_int(json_line, "expander", &exp_idx);
        gridtest_json_int(json_line, "bit", &bit);
        gridtest_probes_release_all(U2_PROBES, U2_PROBE_COUNT);
        i2c_expanders_release_all();
        if (exp_idx >= 0 && exp_idx < 3 && s_pcf_present[exp_idx] && bit >= 0 && bit < 8) {
            uint8_t out = (uint8_t)(~(1U << bit));
            i2c_master_transmit(s_pcf_devs[exp_idx], &out, 1, 30);
        }
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":2,\"cmd\":\"I2C_DRIVE\",\"ok\":true}\n");
    } else if (strcmp(c, "READ_ALL") == 0) {
        uint32_t gpio_mask = gridtest_probes_read_mask(U2_PROBES, U2_PROBE_COUNT);
        uint32_t i2c_mask = i2c_expanders_read_all();
        char resp[160];
        snprintf(resp, sizeof(resp),
            "{\"type\":\"READ\",\"board_id\":2,\"bits\":\"0x%08lX\",\"i2c_bits\":\"0x%06lX\"}\n",
            (unsigned long)gpio_mask, (unsigned long)i2c_mask);
        gridtest_net_send(resp);
    } else if (strcmp(c, "RELEASE") == 0) {
        gridtest_probes_release_all(U2_PROBES, U2_PROBE_COUNT);
        i2c_expanders_release_all();
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":2,\"cmd\":\"RELEASE\",\"ok\":true}\n");
    } else if (strcmp(c, "SCAN_I2C") == 0) {
        i2c_send_scan_report();
    } else if (strcmp(c, "SET_SERVO") == 0 || strcmp(c, "MOVE_AXIS") == 0) {
        int deg = 0;
        if (gridtest_json_int(json_line, "servo_deg", &deg)) {
            servo_set_angle(deg);
        }
    } else if (strcmp(c, "SET_RESULT") == 0) {
        char res[16] = "";
        if (gridtest_json_str(json_line, "result", res, sizeof(res))) {
            if (strcmp(res, "PASS") == 0) servo_set_angle(-45);
            else if (strcmp(res, "FAIL") == 0) servo_set_angle(45);
            else servo_set_angle(0);
        }
    } else if (strcmp(c, "HOME") == 0 || strcmp(c, "E_STOP") == 0) {
        gridtest_probes_release_all(U2_PROBES, U2_PROBE_COUNT);
        i2c_expanders_release_all();
        servo_set_angle(0);
    }
}

void app_main(void) {
    ESP_LOGI(TAG, "Booting U2 (Servo + 3x I2C Boards H1/H2/H3 + 17 Probes)");
    gridtest_probes_init_safe(U2_PROBES, U2_PROBE_COUNT);
    servo_init();
    servo_set_angle(0);
    i2c_expanders_init();

    gridtest_net_start("u2_i2c_servo", on_server_cmd);
}
