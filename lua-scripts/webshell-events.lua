-- webshell-events.lua
-- Diagnostic collector: appends one JSON object per line to
-- events.jsonl in the web-shell shared folder, for every mpv
-- event and relevant property change, with the full event table
-- and a property snapshot taken at that moment.
-- Purpose: learn what the REX/mpv Lua layer actually exposes
-- (playlist handling, titles, paths, end reasons) before
-- designing the progress script on top of it.
local OUT = "/storage/emulated/0/Android/media/com.webshell/events.jsonl"
local utils = require "mp.utils"
local seq = 0

local function sanitize(v, depth)
    depth = depth or 0
    local t = type(v)
    if t == "table" and depth < 4 then
        local out = {}
        for k, val in pairs(v) do
            out[tostring(k)] = sanitize(val, depth + 1)
        end
        return out
    elseif t == "string" or t == "number" or t == "boolean" then
        return v
    end
    return tostring(v)
end

local function snapshot()
    -- Assign first: get_property_native also returns an error
    -- string, which would otherwise land in sanitize's depth.
    local playlist = mp.get_property_native("playlist", {})
    local metadata = mp.get_property_native("metadata", {})
    return {
        path = mp.get_property("path", ""),
        media_title = mp.get_property("media-title", ""),
        force_media_title = mp.get_property("force-media-title", ""),
        filename = mp.get_property("filename", ""),
        time_pos = mp.get_property_number("time-pos", -1),
        duration = mp.get_property_number("duration", -1),
        pause = mp.get_property_bool("pause", false),
        idle_active = mp.get_property_bool("idle-active", false),
        eof_reached = mp.get_property_bool("eof-reached", false),
        playlist_pos = mp.get_property_number("playlist-pos", -1),
        playlist_count = mp.get_property_number("playlist-count", -1),
        playlist = sanitize(playlist),
        chapter = mp.get_property_number("chapter", -1),
        metadata = sanitize(metadata),
    }
end

local function log(kind, data)
    seq = seq + 1
    local entry = {
        seq = seq,
        wall_time = os.time(),
        mpv_time = mp.get_time(),
        kind = kind,
        data = sanitize(data or {}),
        props = snapshot(),
    }
    local f, err = io.open(OUT, "a")
    if not f then
        mp.msg.warn("webshell-events: cannot open " .. OUT ..
                    " (" .. tostring(err) .. ")")
        return
    end
    f:write(utils.format_json(entry) .. "\n")
    f:close()
end

log("script-loaded", { script = "webshell-events" })

for _, name in ipairs({
    "start-file", "file-loaded", "end-file", "seek",
    "playback-restart", "shutdown", "client-message",
}) do
    mp.register_event(name, function(event) log("event:" .. name, event) end)
end

for _, prop in ipairs({ "pause", "playlist-pos", "playlist-count", "path" }) do
    mp.observe_property(prop, "native", function(_, value)
        log("prop:" .. prop, { value = value })
    end)
end
