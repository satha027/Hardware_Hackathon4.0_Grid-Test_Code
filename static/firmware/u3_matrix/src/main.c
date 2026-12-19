/**
 * U3 · Glyph-C6 #3 — Y-Axis Movable Stage (28BYJ-48 on U12 GPIO0..3) & 16 Direct Probes
 */
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "gridtest_common.h"

static const char *TAG = "u3_matrix";

// U3 Direct Probe Channels (16 pins via 2.2k resistors)
static const gridtest_probe_map_t U3_PROBES[] = {
    {14, GPIO_NUM_8},  {15, GPIO_NUM_7},  {16, GPIO_NUM_6},
    {21, GPIO_NUM_4},  {22, GPIO_NUM_5},  {23, GPIO_NUM_9},
    {24, GPIO_NUM_14}, {25, GPIO_NUM_15}, {26, GPIO_NUM_18},
    {27, GPIO_NUM_19}, {28, GPIO_NUM_20}, {29, GPIO_NUM_21},
    {30, GPIO_NUM_22}, {31, GPIO_NUM_23}, {32, GPIO_NUM_17},
    {33, GPIO_NUM_16}
};
#define U3_PROBE_COUNT (sizeof(U3_PROBES) / sizeof(U3_PROBES[0]))

// Y-Axis Movable 28BYJ-48 Stepper on U12 (1A0..1A3 = GPIO0..GPIO3)
static gridtest_stepper_t s_y_stepper;
static portMUX_TYPE s_y_mux = portMUX_INITIALIZER_UNLOCKED;
static volatile int32_t s_y_logical_steps = 0;
static volatile int32_t s_y_target_steps = 0;
static volatile int s_y_dir_sign = -1; // -1 or +1 (persisted in NVS key "y_inv")
static TaskHandle_t s_y_task = NULL;

static void y_stepper_task(void *arg) {
    bool was_moving = false;
    int64_t last_yield_us = esp_timer_get_time();

    while (1) {
        int32_t cur, tgt;
        int dir_sign;
        portENTER_CRITICAL(&s_y_mux);
        cur = s_y_logical_steps;
        tgt = s_y_target_steps;
        dir_sign = s_y_dir_sign;
        portEXIT_CRITICAL(&s_y_mux);

        if (cur == tgt) {
            if (was_moving) {
                gridtest_stepper_release(&s_y_stepper);
                was_moving = false;
                gridtest_nvs_set_int("y_steps", cur);

                char msg[160];
                snprintf(msg, sizeof(msg),
                    "{\"type\":\"AXIS_DONE\",\"board_id\":3,\"axis\":\"Y\",\"steps\":%ld,\"y_mm\":%.2f,\"invert\":%d}\n",
                    (long)cur, (double)cur / 102.4, (dir_sign < 0) ? 1 : 0);
                gridtest_net_send(msg);
            }
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
            last_yield_us = esp_timer_get_time();
            continue;
        }

        was_moving = true;
        int logical_dir = (tgt > cur) ? 1 : -1;
        int physical_dir = logical_dir * dir_sign;
        gridtest_stepper_step_once(&s_y_stepper, physical_dir);

        portENTER_CRITICAL(&s_y_mux);
        if (s_y_logical_steps == cur) {
            s_y_logical_steps = cur + logical_dir;
        }
        portEXIT_CRITICAL(&s_y_mux);

        int rpm = (s_y_stepper.rpm >= 1 && s_y_stepper.rpm <= 30) ? s_y_stepper.rpm : 10;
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

static void on_server_cmd(const char *json_line) {
    char c[32] = "";
    if (!gridtest_json_str(json_line, "cmd", c, sizeof(c))) return;

    if (strcmp(c, "DRIVE_LOW") == 0) {
        int pin = 0;
        if (gridtest_json_int(json_line, "pin", &pin)) {
            bool ok = gridtest_probes_drive_low(U3_PROBES, U3_PROBE_COUNT, pin);
            char resp[96];
            snprintf(resp, sizeof(resp), "{\"type\":\"ACK\",\"board_id\":3,\"cmd\":\"DRIVE_LOW\",\"pin\":%d,\"ok\":%s}\n", pin, ok ? "true" : "false");
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "READ_ALL") == 0) {
        uint32_t mask = gridtest_probes_read_mask(U3_PROBES, U3_PROBE_COUNT);
        char resp[128];
        snprintf(resp, sizeof(resp), "{\"type\":\"READ\",\"board_id\":3,\"bits\":\"0x%08lX\"}\n", (unsigned long)mask);
        gridtest_net_send(resp);
    } else if (strcmp(c, "RELEASE") == 0) {
        gridtest_probes_release_all(U3_PROBES, U3_PROBE_COUNT);
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":3,\"cmd\":\"RELEASE\",\"ok\":true}\n");
    } else if (strcmp(c, "SET_POS") == 0) {
        double y_mm = 0.0;
        if (gridtest_json_double(json_line, "y_mm", &y_mm)) {
            int32_t pos = (int32_t)llround(y_mm * 102.4);
            portENTER_CRITICAL(&s_y_mux);
            s_y_logical_steps = pos;
            s_y_target_steps = pos;
            portEXIT_CRITICAL(&s_y_mux);
            s_y_stepper.current_steps = pos;
            gridtest_nvs_set_int("y_steps", pos);
            char resp[128];
            snprintf(resp, sizeof(resp),
                "{\"type\":\"ACK\",\"board_id\":3,\"cmd\":\"SET_POS\",\"y_mm\":%.2f,\"ok\":true}\n",
                y_mm);
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "SET_DIR") == 0) {
        int inv = 0;
        if (gridtest_json_int(json_line, "invert", &inv)) {
            int sign = inv ? -1 : 1;
            portENTER_CRITICAL(&s_y_mux);
            s_y_dir_sign = sign;
            portEXIT_CRITICAL(&s_y_mux);
            gridtest_nvs_set_int("y_inv", inv ? 1 : 0);
            char resp[128];
            snprintf(resp, sizeof(resp),
                "{\"type\":\"ACK\",\"board_id\":3,\"cmd\":\"SET_DIR\",\"invert\":%d,\"dir_sign\":%d,\"ok\":true}\n",
                inv ? 1 : 0, sign);
            gridtest_net_send(resp);
        }
    } else if (strcmp(c, "SET_SPEED") == 0) {
        int rpm = 10;
        if (gridtest_json_int(json_line, "rpm", &rpm)) {
            gridtest_stepper_set_rpm(&s_y_stepper, rpm);
        }
    } else if (strcmp(c, "MOVE_Y") == 0 || strcmp(c, "MOVE_AXIS") == 0) {
        int rpm = 0, steps = 0;
        double y_mm = 0.0, turns = 0.0;
        if (gridtest_json_int(json_line, "rpm", &rpm)) {
            gridtest_stepper_set_rpm(&s_y_stepper, rpm);
        }
        bool has_target = false;
        int32_t new_target = 0;
        if (gridtest_json_int(json_line, "steps", &steps)) {
            portENTER_CRITICAL(&s_y_mux);
            new_target = s_y_logical_steps + steps;
            s_y_target_steps = new_target;
            portEXIT_CRITICAL(&s_y_mux);
            has_target = true;
        } else if (gridtest_json_double(json_line, "turns", &turns)) {
            portENTER_CRITICAL(&s_y_mux);
            new_target = s_y_logical_steps + (int32_t)llround(turns * GRIDTEST_STEPS_PER_REV);
            s_y_target_steps = new_target;
            portEXIT_CRITICAL(&s_y_mux);
            has_target = true;
        } else if (gridtest_json_double(json_line, "y_mm", &y_mm)) {
            // 20 mm/rev lead screw, 2048 steps/rev -> 102.4 steps/mm
            new_target = (int32_t)llround(y_mm * 102.4);
            portENTER_CRITICAL(&s_y_mux);
            s_y_target_steps = new_target;
            portEXIT_CRITICAL(&s_y_mux);
            has_target = true;
        }
        if (has_target && s_y_task) {
            xTaskNotifyGive(s_y_task);
        }
    } else if (strcmp(c, "HOME") == 0 || strcmp(c, "E_STOP") == 0 || strcmp(c, "STOP") == 0) {
        if (strcmp(c, "HOME") == 0) {
            portENTER_CRITICAL(&s_y_mux);
            s_y_logical_steps = 0;
            s_y_target_steps = 0;
            portEXIT_CRITICAL(&s_y_mux);
            s_y_stepper.current_steps = 0;
            gridtest_nvs_set_int("y_steps", 0);
        } else {
            portENTER_CRITICAL(&s_y_mux);
            s_y_target_steps = s_y_logical_steps;
            portEXIT_CRITICAL(&s_y_mux);
        }
        gridtest_probes_release_all(U3_PROBES, U3_PROBE_COUNT);
        gridtest_stepper_release(&s_y_stepper);
        gridtest_net_send("{\"type\":\"ACK\",\"board_id\":3,\"cmd\":\"STOP_OR_HOME\",\"ok\":true}\n");
    }
}

void app_main(void) {
    ESP_LOGI(TAG, "Booting U3 (Y-Axis Movable Stage + 16 Probes)");
    gridtest_probes_init_safe(U3_PROBES, U3_PROBE_COUNT);
    // Wiring order: IN1 (GPIO0), IN3 (GPIO2), IN2 (GPIO1), IN4 (GPIO3)
    gridtest_stepper_init(&s_y_stepper, GPIO_NUM_0, GPIO_NUM_2, GPIO_NUM_1, GPIO_NUM_3);

    int32_t saved_inv = 1;
    if (gridtest_nvs_get_int("y_inv", &saved_inv)) {
        s_y_dir_sign = saved_inv ? -1 : 1;
    }
    int32_t saved_steps = 0;
    if (gridtest_nvs_get_int("y_steps", &saved_steps)) {
        s_y_logical_steps = saved_steps;
        s_y_target_steps = saved_steps;
    }
    s_y_stepper.current_steps = s_y_logical_steps;
    ESP_LOGI(TAG, "Restored Y state: steps=%ld (%.2f mm), invert=%d",
             (long)s_y_logical_steps, (double)s_y_logical_steps / 102.4, (s_y_dir_sign < 0) ? 1 : 0);

    xTaskCreate(y_stepper_task, "u3_y_axis", 3072, NULL, 5, &s_y_task);
    gridtest_net_start("u3_matrix", on_server_cmd);
}
