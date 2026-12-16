#!/usr/bin/env bash
# Shared Docker startup for Linux entry points. Sourcing this file has no side effects.

mcpkit_docker_cli_ready() {
    docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1
}

mcpkit_docker_endpoint() {
    local context endpoint
    endpoint="${DOCKER_HOST:-}"
    if [ -z "$endpoint" ]; then
        context="$(docker context show 2>/dev/null || true)"
        if [ -n "$context" ]; then
            endpoint="$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
        fi
    fi
    printf '%s' "$endpoint"
}

# Serialise container starts across kit units. Type=oneshot starts run in
# parallel at boot, and concurrent health checks make them time out.
mcpkit_acquire_start_lock() {
    local lock="/tmp/mcpkit-start-${UID}.lock"
    command -v flock >/dev/null 2>&1 || return 0
    exec 9>>"$lock" || return 0
    flock 9 || return 0
}

mcpkit_require_docker() {
    local context endpoint i state wait_seconds
    if ! command -v docker >/dev/null 2>&1; then
        echo 'Docker CLI не найден. Установите Docker Engine и Compose plugin.' >&2
        return 1
    fi
    if mcpkit_docker_cli_ready; then
        return 0
    fi

    # Never start a local system service to "repair" an explicitly selected
    # remote/rootless/Desktop daemon. In particular, do not modify contexts.
    context="$(docker context show 2>/dev/null || true)"
    endpoint="$(mcpkit_docker_endpoint)"
    case "$endpoint" in
        ''|unix:///var/run/docker.sock|unix:///run/docker.sock) ;;
        *)
            echo "Выбран нестандартный Docker endpoint ($endpoint); системная служба не запускается. Запустите и настройте выбранный Docker самостоятельно." >&2
            return 1
            ;;
    esac
    if [ -n "${DOCKER_CONTEXT:-}" ] && [ "${DOCKER_CONTEXT}" != default ]; then
        echo 'Выбран нестандартный Docker context; системная служба не запускается автоматически.' >&2
        return 1
    fi
    if [ -n "$context" ] && [ "$context" != default ]; then
        echo "Выбран Docker context $context; системная служба не запускается автоматически." >&2
        return 1
    fi

    if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
        state="$(systemctl is-active docker 2>/dev/null || true)"
        case "$state" in
            active)
                # The daemon is running but this user cannot reach it, so a
                # restart would not fix the socket permissions.
                for i in 1 2 3 4 5; do
                    mcpkit_docker_cli_ready && return 0
                    sleep 1
                done
                echo 'Служба Docker работает, но текущий пользователь не имеет доступа к выбранному демону. Проверьте сокет и членство в группе docker; после изменения группы нужен новый вход.' >&2
                return 1
                ;;
            activating|reloading)
                ;;
            *)
                echo 'Запуск службы Docker через systemctl (может потребоваться sudo)...'
                if [ "$(id -u)" -eq 0 ]; then
                    systemctl start docker || { echo 'Не удалось запустить службу Docker.' >&2; return 1; }
                elif command -v sudo >/dev/null 2>&1; then
                    if [ -t 0 ]; then
                        sudo systemctl start docker || { echo 'Не удалось запустить службу Docker через sudo.' >&2; return 1; }
                    else
                        sudo -n systemctl start docker || echo 'Для запуска Docker нужен sudo без пароля; ждём, пока служба поднимется сама.' >&2
                    fi
                else
                    echo 'Для запуска Docker требуется sudo или администратор.' >&2; return 1
                fi
                ;;
        esac
        wait_seconds="${MCPKIT_DOCKER_WAIT_SECONDS:-300}"
        for i in $(seq 1 "$wait_seconds"); do
            mcpkit_docker_cli_ready && return 0
            sleep 1
        done
        echo "Docker не стал доступен за ${wait_seconds} секунд. Проверьте service docker status, журналы и права на сокет; после добавления в группу docker нужен новый вход." >&2
        return 1
    elif command -v service >/dev/null 2>&1; then
        if service docker status >/dev/null 2>&1; then
            echo 'Служба Docker работает, но текущий пользователь не имеет доступа к демону. Проверьте права и повторный вход.' >&2
            return 1
        fi
        echo 'Запуск службы Docker через service (может потребоваться sudo)...'
        if [ "$(id -u)" -eq 0 ]; then
            service docker start || { echo 'Не удалось запустить службу Docker.' >&2; return 1; }
        elif command -v sudo >/dev/null 2>&1; then
            if [ -t 0 ]; then
                sudo service docker start || { echo 'Не удалось запустить службу Docker через sudo.' >&2; return 1; }
            else
                sudo -n service docker start || echo 'Для запуска Docker нужен sudo без пароля; ждём, пока служба поднимется сама.' >&2
            fi
        else
            echo 'Для запуска Docker требуется sudo или администратор.' >&2; return 1
        fi
        wait_seconds="${MCPKIT_DOCKER_WAIT_SECONDS:-300}"
        for i in $(seq 1 "$wait_seconds"); do
            mcpkit_docker_cli_ready && return 0
            sleep 1
        done
        echo "Docker не стал доступен за ${wait_seconds} секунд. Проверьте service docker status, журналы и права на сокет; после добавления в группу docker нужен новый вход." >&2
        return 1
    else
        echo 'Не найден systemd или service для запуска Docker. Запустите выбранный демон вручную.' >&2
        return 1
    fi
}
