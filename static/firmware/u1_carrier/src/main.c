/**
 * U1 · Glyph-C6 #1 — Up/Down Z-Axis Stepper, Limit Switches, Red/Green LEDs, Buzzer & 11 Probes
 */
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "gridtest_common.h"

static const char *TAG = "u1_carrier";

// U1 Direct Probe Channels (11 pins via 2.2k resistors)
static const gridtest_probe_map_t U1_PROBES[] = {
    {1, GPIO_NUM_8},  {2, GPIO_NUM_7},  {3, GPIO_NUM_6},
    {4, GPIO_NUM_4},  {5, GPIO_NUM_5},  {6, GPIO_NUM_9},
    {7, GPIO_NUM_19}, {10, GPIO_NUM_22},{11, GPIO_NUM_23},
    {12, GPIO_NUM_17},{13, GPIO_NUM_16}
};
#define U1_PROBE_COUNT (sizeof(U1_PROBES) / sizeof(U1_PROBES[0]))

// Carrier Peripherals on U1
#define PIN_LED_RED    GPIO_NUM_14
#define PIN_LED_GREEN  GPIO_NUM_15
#define PIN_BUZZER     GPIO_NUM_18
#define PIN_LIM_U36    GPIO_NUM_21
#define PIN_LIM_U37    GPIO_NUM_20

// Z-Axis 28BYJ-48 Stepper on U4 (A0..A3 = GPIO0..GPIO3)
static gridtest_stepper_t s_z_stepper;
static portMUX_TYPE s_z_mux = portMUX_INITIALIZER_UNLOCKED;
static volatile int32_t s_z_logical_steps = (int32_t)(60.0 * 102.4); // Match /3d home zCarr = 60.0 mm
static volatile int32_t s_z_target_steps = (int32_t)(60.0 * 102.4);
static volatile int s_z_dir_sign = 1; // +1 or -1 (persisted in NVS key "z_inv")
static volatile bool s_z_moving = false;
static volatile bool s_ext_moving = false; // Mirror Y-axis (U3) motion from bridge
static TaskHandle_t s_z_task = NULL;

static void update_motion_leds(void) {
    bool moving = s_z_moving || s_ext_moving;
    gpio_set_level(PIN_LED_RED, moving ? 1 : 0);
    gpio_set_level(PIN_LED_GREEN, moving ? 0 : 1);
}

static void beep(int ms) {
    gpio_set_level(PIN_BUZZER, 1);
    vTaskDelay(pdMS_TO_TICKS(ms));
    gpio_set_level(PIN_BUZZER, 0);
}

static void z_stepper_task(void *arg) {
    bool was_moving = false;
    int64_t last_yield_us = esp_timer_get_time();

    while (1) {
        int32_t cur, tgt;
        int dir_sign;
        portENTER_CRITICAL(&s_z_mux);
        cur = s_z_logical_steps;
        tgt = s_z_target_steps;
        dir_sign = s_z_dir_sign;
        portEXIT_CRITICAL(&s_z_mux);

        if (cur == tgt) {
            if (was_moving) {
                gridtest_stepper_release(&s_z_stepper);
                was_moving = false;
                s_z_moving = false;
                update_motion_leds();
                gridtest_nvs_set_int("z_steps", cur);

                char msg[160];
                snprintf(msg, sizeof(msg),
                    "{\"type\":\"AXIS_DONE\",\"board_id\":1,\"axis\":\"Z\",\"steps\":%ld,\"z_mm\":%.2f,\"invert\":%d}\n",
                    (long)cur, (double)cur / 102.4, (dir_sign < 0) ? 1 : 0);
                gridtest_net_send(msg);
            }
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
            last_yield_us = esp_timer_get_time();
            continue;
        }

        if (!was_moving) {
            was_moving = true;
            s_z_moving = true;
            update_motion_leds();
        }
        int logical_dir = (tgt > cur) ? 1 : -1;
        int physical_dir = logical_dir * dir_sign;
        gridtest_stepper_step_once(&s_z_stepper, physical_dir);

        portENTER_CRITICAL(&s_z_mux);
        if (s_z_logical_steps == cur) {
            s_z_logical_steps = cur + logical_dir;
        }
        portEXIT_CRITICAL(&s_z_mux);

        int rpm = (s_z_stepper.rpm >= 1 && s_z_stepper.rpm <= 30) ? s_z_stepper.rpm : 10;
        uint32_t step_delay_us = (uint32_t)(60000000UL / ((uint32_t)GRIDTEST_STEPS_PER_REV * (uint32_t)rpm));
        if (step_delay_us >= 10000U) {
            vTaskDelay(pdMS_TO_TICKS(step_delay_us / 1000U));
            uint32_t rem = step_delay_us % 10000U;
            if (rem > 0) esp_rom_delay_us(rem);
            last_yield_us = esp_timer_get_time();
        } else {
            esp_rom_delay_us(step_delay_us);
            int64_t now_us = esp_timer_get_time();
            if (now_us - last_yield_us >= 100000LL) {
                vTaskDelay(1);
                last_yield_us = esp_timer_get_time();
            }
        }
    }
}

static void limit_switch_task(void *arg) {
    int last_u36 = -1, last_u37 = -1;
    while (1) {
        int u36 = (gpio_get_level(PIN_LIM_U36) == 0) ? 1 : 0;
        int u37 = (gpio_get_level(PIN_LIM_U37) == 0) ? 1 : 0;
        if (u36 != last_u36 || u37 != last_u37) {
            last_u36 = u36;
            last_u37 = u37;
            char msg[128];
            snprintf(msg, sizeof(msg),
                "{\"type\":\"LID_EVENT\",\"board_id\":1,\"u36\":%d,\"u37\":%d,\"lid_closed\":%s}\n",
                u36, u37, (u36 || u37) ? "true" : "false");
            gridtest_net_send(msg);
        }
        vTaskDelay(pdMS_TO_TICKS(40));
    }
}

static void on_server_cmd(const char *json_line) {
    char c[32] = "";
    if (!gridtest_json_str(json_line, "cmd", c, sizeof(c))) return;

    if (strcmp(c, "DRIVE_LOW") == 0) {
        int pin = 0;
        if (gridtest_json_int(json_line, "pin", &pin)) {
            bool ok = gridtest_probes_drive_low(U1_PROBES, U1_PROBE_COUNT, pin);
            char resp[96];
            snprintf(resp, sizeof(resp), "{\"type\":\"ACK\",\"board_id\":1,\"cmd\":\"DRIVE_LOW\",\"pin\":%d,\"ok\":%s}\n", pin, ok ? "true" : "false");
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "READ_ALL") == 0) {
        uint32_t mask = gridtest_probes_read_mask(U1_PROBES, U1_PROBE_COUNT);
        char resp[128];
        snprintf(resp, sizeof(resp), "{\"type\":\"READ\",\"board_id\":1,\"bits\":\"0x%08lX\"}\n", (unsigned long)mask);
        gridtest_net_send(resp);
    } else if (strcmp(c, "RELEASE") == 0) {
        gridtest_probes_release_all(U1_PROBES, U1_PROBE_COUNT);
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":1,\"cmd\":\"RELEASE\",\"ok\":true}\n");
    } else if (strcmp(c, "SET_POS") == 0) {
        double z_mm = 60.0;
        if (gridtest_json_double(json_line, "z_mm", &z_mm)) {
            int32_t pos = (int32_t)llround(z_mm * 102.4);
            portENTER_CRITICAL(&s_z_mux);
            s_z_logical_steps = pos;
            s_z_target_steps = pos;
            portEXIT_CRITICAL(&s_z_mux);
            s_z_stepper.current_steps = pos;
            gridtest_nvs_set_int("z_steps", pos);
            char resp[128];
            snprintf(resp, sizeof(resp),
                "{\"type\":\"ACK\",\"board_id\":1,\"cmd\":\"SET_POS\",\"z_mm\":%.2f,\"ok\":true}\n",
                z_mm);
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "SET_DIR") == 0) {
        int inv = 0;
        if (gridtest_json_int(json_line, "invert", &inv)) {
            int sign = inv ? -1 : 1;
            portENTER_CRITICAL(&s_z_mux);
            s_z_dir_sign = sign;
            portEXIT_CRITICAL(&s_z_mux);
            gridtest_nvs_set_int("z_inv", inv ? 1 : 0);
            char resp[128];
            snprintf(resp, sizeof(resp),
                "{\"type\":\"ACK\",\"board_id\":1,\"cmd\":\"SET_DIR\",\"invert\":%d,\"dir_sign\":%d,\"ok\":true}\n",
                inv ? 1 : 0, sign);
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "SET_SPEED") == 0) {
        int rpm = 10;
        if (gridtest_json_int(json_line, "rpm", &rpm)) {
            gridtest_stepper_set_rpm(&s_z_stepper, rpm);
        }
    } else if (strcmp(c, "MOVE_Z") == 0 || strcmp(c, "MOVE_AXIS") == 0) {
        int rpm = 0, steps = 0;
        double z_mm = 0.0, turns = 0.0;
        if (gridtest_json_int(json_line, "rpm", &rpm)) {
            gridtest_stepper_set_rpm(&s_z_stepper, rpm);
        }
        bool has_target = false;
        int32_t new_target = 0;
        if (gridtest_json_int(json_line, "steps", &steps)) {
            portENTER_CRITICAL(&s_z_mux);
            new_target = s_z_logical_steps + steps;
            s_z_target_steps = new_target;
            portEXIT_CRITICAL(&s_z_mux);
            has_target = true;
        } else if (gridtest_json_double(json_line, "turns", &turns)) {
            portENTER_CRITICAL(&s_z_mux);
            new_target = s_z_logical_steps + (int32_t)llround(turns * GRIDTEST_STEPS_PER_REV);
            s_z_target_steps = new_target;
            portEXIT_CRITICAL(&s_z_mux);
            has_target = true;
        } else if (gridtest_json_double(json_line, "z_mm", &z_mm)) {
            // 20 mm/rev quad helical, 2048 steps/rev -> 102.4 steps/mm
            new_target = (int32_t)llround(z_mm * 102.4);
            portENTER_CRITICAL(&s_z_mux);
            s_z_target_steps = new_target;
            portEXIT_CRITICAL(&s_z_mux);
            has_target = true;
        }
        if (has_target && s_z_task) {
            xTaskNotifyGive(s_z_task);
        }
    } else if (strcmp(c, "HOME") == 0 || strcmp(c, "E_STOP") == 0 || strcmp(c, "STOP") == 0) {
        if (strcmp(c, "HOME") == 0) {
            int32_t home_steps = (int32_t)llround(60.0 * 102.4);
            portENTER_CRITICAL(&s_z_mux);
            s_z_logical_steps = home_steps;
            s_z_target_steps = home_steps;
            portEXIT_CRITICAL(&s_z_mux);
            s_z_stepper.current_steps = home_steps;
            gridtest_nvs_set_int("z_steps", home_steps);
        } else {
            portENTER_CRITICAL(&s_z_mux);
            s_z_target_steps = s_z_logical_steps;
            portEXIT_CRITICAL(&s_z_mux);
        }
        gridtest_probes_release_all(U1_PROBES, U1_PROBE_COUNT);
        gridtest_stepper_release(&s_z_stepper);
        s_z_moving = false;
        s_ext_moving = false;
        update_motion_leds();
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":1,\"cmd\":\"STOP_OR_HOME\",\"ok\":true}\n");
    } else if (strcmp(c, "SET_MOVING") == 0) {
        int moving = 0;
        if (gridtest_json_int(json_line, "moving", &moving)) {
            s_ext_moving = (moving != 0);
            update_motion_leds();
        }
    } else if (strcmp(c, "SET_RESULT") == 0) {
        char res[16] = "";
        if (gridtest_json_str(json_line, "result", res, sizeof(res))) {
            if (strcmp(res, "PASS") == 0) {
                gpio_set_level(PIN_LED_GREEN, 1);
                gpio_set_level(PIN_LED_RED, 0);
                beep(90);
            } else if (strcmp(res, "FAIL") == 0) {
                gpio_set_level(PIN_LED_GREEN, 0);
                gpio_set_level(PIN_LED_RED, 1);
                beep(120);
                vTaskDelay(pdMS_TO_TICKS(80));
                beep(120);
            } else {
                gpio_set_level(PIN_LED_GREEN, 0);
                gpio_set_level(PIN_LED_RED, 0);
            }
        }
    }
}

void app_main(void) {
    ESP_LOGI(TAG, "Booting U1 (Up/Down Z-Axis + LEDs + 11 Probes)");
    gridtest_probes_init_safe(U1_PROBES, U1_PROBE_COUNT);

    gpio_config_t out_cfg = {
        .pin_bit_mask = (1ULL << PIN_LED_RED) | (1ULL << PIN_LED_GREEN) | (1ULL << PIN_BUZZER),
        .mode = GPIO_MODE_OUTPUT
    };
    gpio_config(&out_cfg);
    gpio_set_level(PIN_LED_RED, 0);
    gpio_set_level(PIN_LED_GREEN, 1); // Idle / Ready
    gpio_set_level(PIN_BUZZER, 0);

    gpio_config_t lim_cfg = {
        .pin_bit_mask = (1ULL << PIN_LIM_U36) | (1ULL << PIN_LIM_U37),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE
    };
    gpio_config(&lim_cfg);

    // Wiring order: IN1 (GPIO0), IN3 (GPIO2), IN2 (GPIO1), IN4 (GPIO3)
    gridtest_stepper_init(&s_z_stepper, GPIO_NUM_0, GPIO_NUM_2, GPIO_NUM_1, GPIO_NUM_3);

    int32_t saved_inv = 0;
    if (gridtest_nvs_get_int("z_inv", &saved_inv)) {
        s_z_dir_sign = saved_inv ? -1 : 1;
    }
    int32_t saved_steps = (int32_t)llround(60.0 * 102.4);
    if (gridtest_nvs_get_int("z_steps", &saved_steps)) {
        s_z_logical_steps = saved_steps;
        s_z_target_steps = saved_steps;
    }
    s_z_stepper.current_steps = s_z_logical_steps;
    ESP_LOGI(TAG, "Restored Z state: steps=%ld (%.2f mm), invert=%d",
             (long)s_z_logical_steps, (double)s_z_logical_steps / 102.4, (s_z_dir_sign < 0) ? 1 : 0);

    xTaskCreate(z_stepper_task, "u1_z_axis", 3072, NULL, 5, &s_z_task);
    xTaskCreate(limit_switch_task, "u1_limits", 3072, NULL, 4, NULL);

    gridtest_net_start("u1_carrier", on_server_cmd);
}
