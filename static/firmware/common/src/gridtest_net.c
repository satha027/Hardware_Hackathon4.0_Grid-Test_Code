#include "gridtest_common.h"

#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <arpa/inet.h>
#include <unistd.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_mac.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "nvs.h"

static const char *TAG = "gridtest_net";

static char s_role_name[32] = "unknown";
static gridtest_cmd_cb_t s_cmd_cb = NULL;

static bool s_wifi_connected = false;
static char s_local_ip[20] = "0.0.0.0";
static char s_mac_str[18] = "00:00:00:00:00:00";

static char s_server_ip[32] = "";
static int s_server_port = DEFAULT_SERVER_PORT;
static int s_tcp_sock = -1;
static SemaphoreHandle_t s_tx_mutex = NULL;

static void load_wifi_from_nvs(char *ssid, size_t ssid_len, char *pass, size_t pass_len) {
    strncpy(ssid, WIFI_SSID, ssid_len - 1);
    strncpy(pass, WIFI_PASS, pass_len - 1);

    nvs_handle_t h;
    if (nvs_open("gridtest", NVS_READONLY, &h) == ESP_OK) {
        size_t sl = ssid_len, pl = pass_len;
        nvs_get_str(h, "wifi_ssid", ssid, &sl);
        nvs_get_str(h, "wifi_pass", pass, &pl);
        nvs_close(h);
    }
}

void gridtest_net_set_wifi(const char *ssid, const char *pass) {
    if (!ssid || !ssid[0]) return;
    nvs_handle_t h;
    if (nvs_open("gridtest", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "wifi_ssid", ssid);
        nvs_set_str(h, "wifi_pass", pass ? pass : "");
        nvs_commit(h);
        nvs_close(h);
    }

    wifi_config_t wc = {0};
    strncpy((char *)wc.sta.ssid, ssid, sizeof(wc.sta.ssid) - 1);
    if (pass) strncpy((char *)wc.sta.password, pass, sizeof(wc.sta.password) - 1);

    s_server_ip[0] = '\0';
    if (s_tcp_sock >= 0) {
        close(s_tcp_sock);
        s_tcp_sock = -1;
    }
    esp_wifi_disconnect();
    esp_wifi_set_config(WIFI_IF_STA, &wc);
    esp_wifi_connect();
    ESP_LOGI(TAG, "Updated Wi-Fi credentials to SSID=%s and reconnecting", ssid);
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data) {
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        s_wifi_connected = false;
        s_server_ip[0] = '\0'; // Force fresh UDP discovery when network changes
        if (s_tcp_sock >= 0) {
            close(s_tcp_sock);
            s_tcp_sock = -1;
        }
        ESP_LOGW(TAG, "Wi-Fi disconnected; retrying + clearing cached server IP");
        vTaskDelay(pdMS_TO_TICKS(1000));
        esp_wifi_connect();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *ev = (ip_event_got_ip_t *)data;
        snprintf(s_local_ip, sizeof(s_local_ip), IPSTR, IP2STR(&ev->ip_info.ip));
        s_wifi_connected = true;
        s_server_ip[0] = '\0'; // Re-discover server on new subnet
        ESP_LOGI(TAG, "Got IP: %s (starting auto-discovery)", s_local_ip);
    }
}

bool gridtest_net_is_connected(void) {
    return s_wifi_connected && s_tcp_sock >= 0;
}

bool gridtest_net_send(const char *json_str) {
    if (!json_str || s_tcp_sock < 0) return false;
    if (xSemaphoreTake(s_tx_mutex, pdMS_TO_TICKS(100)) != pdTRUE) return false;
    int len = (int)strlen(json_str);
    int sent = send(s_tcp_sock, json_str, len, 0);
    xSemaphoreGive(s_tx_mutex);
    return sent == len;
}

static void discovery_beacon_task(void *arg) {
    int udp_sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    int broadcast = 1;
    setsockopt(udp_sock, SOL_SOCKET, SO_BROADCAST, &broadcast, sizeof(broadcast));

    struct sockaddr_in bind_addr = {
        .sin_family = AF_INET,
        .sin_port = htons(DISCOVERY_UDP_PORT),
        .sin_addr.s_addr = htonl(INADDR_ANY)
    };
    bind(udp_sock, (struct sockaddr *)&bind_addr, sizeof(bind_addr));

    struct timeval tv = { .tv_sec = 1, .tv_usec = 0 };
    setsockopt(udp_sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    char pkt[256];
    char rx[256];

    while (1) {
        if (s_wifi_connected) {
            // Broadcast DISCOVER / PING beacon so server always finds this C6 even across subnet changes
            snprintf(pkt, sizeof(pkt),
                "{\"type\":\"DISCOVER\",\"board_id\":%d,\"role\":\"%s\",\"mac\":\"%s\",\"ip\":\"%s\",\"fw\":\"%s\",\"connected\":%s}\n",
                BOARD_ID, s_role_name, s_mac_str, s_local_ip, FW_VERSION,
                (s_tcp_sock >= 0) ? "true" : "false");

            struct sockaddr_in bcast_addr = {
                .sin_family = AF_INET,
                .sin_port = htons(DISCOVERY_UDP_PORT),
                .sin_addr.s_addr = htonl(INADDR_BROADCAST)
            };
            sendto(udp_sock, pkt, strlen(pkt), 0, (struct sockaddr *)&bcast_addr, sizeof(bcast_addr));

            // Listen for SERVER_HERE response from Local Python Server
            struct sockaddr_in src_addr;
            socklen_t slen = sizeof(src_addr);
            int rlen = recvfrom(udp_sock, rx, sizeof(rx) - 1, 0, (struct sockaddr *)&src_addr, &slen);
            if (rlen > 0) {
                rx[rlen] = '\0';
                char type_val[32] = "";
                if (gridtest_json_str(rx, "type", type_val, sizeof(type_val)) &&
                    strcmp(type_val, "SERVER_HERE") == 0) {
                    char sip[32] = "";
                    int sport = 0;
                    if (gridtest_json_str(rx, "server_ip", sip, sizeof(sip)) && sip[0]) {
                        strncpy(s_server_ip, sip, sizeof(s_server_ip) - 1);
                    } else {
                        inet_ntoa_r(src_addr.sin_addr, s_server_ip, sizeof(s_server_ip));
                    }
                    if (gridtest_json_int(rx, "tcp_port", &sport) && sport > 0) {
                        s_server_port = sport;
                    }
                    ESP_LOGI(TAG, "Discovered Local Server at %s:%d", s_server_ip, s_server_port);
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(s_tcp_sock >= 0 ? 3000 : 1500));
    }
}

static void tcp_client_task(void *arg) {
    char rx_buf[1024];
    char line_buf[1024];
    int line_pos = 0;
    int64_t last_ping_us = 0;

    while (1) {
        if (!s_wifi_connected || s_server_ip[0] == '\0') {
            vTaskDelay(pdMS_TO_TICKS(300));
            continue;
        }

        int sock = socket(AF_INET, SOCK_STREAM, IPPROTO_IP);
        if (sock < 0) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }

        int nodelay = 1;
        setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));
        struct timeval rcv_to = { .tv_sec = 2, .tv_usec = 0 };
        setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &rcv_to, sizeof(rcv_to));

        struct sockaddr_in dest = {
            .sin_family = AF_INET,
            .sin_port = htons(s_server_port)
        };
        inet_pton(AF_INET, s_server_ip, &dest.sin_addr);

        if (connect(sock, (struct sockaddr *)&dest, sizeof(dest)) != 0) {
            close(sock);
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }

        s_tcp_sock = sock;
        line_pos = 0;
        ESP_LOGI(TAG, "TCP connected to %s:%d", s_server_ip, s_server_port);

        char hello[256];
        snprintf(hello, sizeof(hello),
            "{\"type\":\"HELLO\",\"board_id\":%d,\"role\":\"%s\",\"ip\":\"%s\",\"mac\":\"%s\",\"fw\":\"%s\"}\n",
            BOARD_ID, s_role_name, s_local_ip, s_mac_str, FW_VERSION);
        gridtest_net_send(hello);
        last_ping_us = esp_timer_get_time();

        while (s_wifi_connected && s_tcp_sock == sock) {
            int rlen = recv(sock, rx_buf, sizeof(rx_buf), 0);
            if (rlen > 0) {
                for (int i = 0; i < rlen; i++) {
                    char c = rx_buf[i];
                    if (c == '\n') {
                        line_buf[line_pos] = '\0';
                        if (line_pos > 0) {
                            char cmd_val[32] = "";
                            if (gridtest_json_str(line_buf, "cmd", cmd_val, sizeof(cmd_val))) {
                                if (strcmp(cmd_val, "OTA_UPDATE") == 0) {
                                    char url[256] = "";
                                    if (gridtest_json_str(line_buf, "url", url, sizeof(url))) {
                                        gridtest_ota_start(url);
                                    }
                                } else if (strcmp(cmd_val, "SET_WIFI") == 0) {
                                    char ss[33] = "", pw[65] = "";
                                    if (gridtest_json_str(line_buf, "ssid", ss, sizeof(ss))) {
                                        gridtest_json_str(line_buf, "pass", pw, sizeof(pw));
                                        gridtest_net_set_wifi(ss, pw);
                                    }
                                } else if (s_cmd_cb) {
                                    s_cmd_cb(line_buf);
                                }
                            }
                        }
                        line_pos = 0;
                    } else if (c != '\r' && line_pos < (int)sizeof(line_buf) - 1) {
                        line_buf[line_pos++] = c;
                    }
                }
            } else if (rlen == 0) {
                break; // Server closed connection
            }

            // Automatic periodic PING every 3 seconds
            int64_t now_us = esp_timer_get_time();
            if (now_us - last_ping_us >= 3000000LL) {
                char ping_msg[128];
                snprintf(ping_msg, sizeof(ping_msg),
                    "{\"type\":\"PING\",\"board_id\":%d,\"uptime_ms\":%lld}\n",
                    BOARD_ID, (long long)(now_us / 1000LL));
                if (!gridtest_net_send(ping_msg)) break;
                last_ping_us = now_us;
            }
        }

        if (s_tcp_sock == sock) s_tcp_sock = -1;
        close(sock);
        ESP_LOGW(TAG, "TCP disconnected; re-connecting...");
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

static void ensure_nvs_ready(void) {
    static bool s_nvs_inited = false;
    if (s_nvs_inited) return;
    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    s_nvs_inited = true;
}

bool gridtest_nvs_get_int(const char *key, int32_t *out) {
    if (!key || !out) return false;
    ensure_nvs_ready();
    nvs_handle_t h;
    if (nvs_open("gridtest", NVS_READONLY, &h) != ESP_OK) return false;
    esp_err_t err = nvs_get_i32(h, key, out);
    nvs_close(h);
    return err == ESP_OK;
}

void gridtest_nvs_set_int(const char *key, int32_t val) {
    if (!key) return;
    ensure_nvs_ready();
    nvs_handle_t h;
    if (nvs_open("gridtest", NVS_READWRITE, &h) != ESP_OK) return;
    nvs_set_i32(h, key, val);
    nvs_commit(h);
    nvs_close(h);
}

void gridtest_net_start(const char *role_name, gridtest_cmd_cb_t on_cmd) {
    if (role_name) strncpy(s_role_name, role_name, sizeof(s_role_name) - 1);
    s_cmd_cb = on_cmd;
    s_tx_mutex = xSemaphoreCreateMutex();

    ensure_nvs_ready();

    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(s_mac_str, sizeof(s_mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);

    esp_netif_init();
    esp_event_loop_create_default();
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_wifi_init(&cfg);
    esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &wifi_event_handler, NULL);
    esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &wifi_event_handler, NULL);

    char ssid[33] = {0}, pass[65] = {0};
    load_wifi_from_nvs(ssid, sizeof(ssid), pass, sizeof(pass));

    wifi_config_t wc = {0};
    strncpy((char *)wc.sta.ssid, ssid, sizeof(wc.sta.ssid) - 1);
    strncpy((char *)wc.sta.password, pass, sizeof(wc.sta.password) - 1);
    wc.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;

    esp_wifi_set_mode(WIFI_MODE_STA);
    esp_wifi_set_config(WIFI_IF_STA, &wc);
    esp_wifi_start();

    xTaskCreate(discovery_beacon_task, "gridtest_disc", 4096, NULL, 4, NULL);
    xTaskCreate(tcp_client_task, "gridtest_tcp", 6144, NULL, 5, NULL);
}
