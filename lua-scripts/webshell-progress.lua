-- webshell-progress.lua (direct, event-driven, no tick)
-- Writes progress.json as a plain list, one entry per video:
--   [{"title":"Item 1","index":0,"position":2.99,"duration":10.11},
--    {"title":"Item 2","index":1,"position":51.03,"duration":67.22}]
-- title    = force-media-title, i.e. the name from video_list.name
-- index    = order the item first appeared in this session
-- position = seconds watched (time-pos), duration = total seconds
--
-- Why title is the key: checking the REX source, the app keeps
-- the external playlist to itself and hands mpv one fd:// file
-- at a time; the only per-item data it sets on mpv is
-- force-media-title. No property exposes the original link or
-- the playlist index, so the page maps title -> its own list.
-- (For http streams, path would be the URL; for content:// it
-- is fd:// or a resolved file path, never the original URI.)
local OUT = "/storage/emulated/0/Android/media/com.webshell/progress.json"
local utils = require "mp.utils"
local items = {}
local current = nil

local function write()
    local tmp = OUT .. ".tmp"
    local f, err = io.open(tmp, "w")
    if not f then
        mp.msg.warn("webshell-progress-v8: cannot open " .. tmp ..
                    " (" .. tostring(err) .. ")")
        return
    end
    f:write(utils.format_json(items))
    f:close()
    os.rename(tmp, OUT)
end

local function record()
    local duration = mp.get_property_number("duration", 0)
    local title = mp.get_property("force-media-title", "")
    if duration <= 0 or title == "" then return end
    local entry = nil
    for _, item in ipairs(items) do
        if item.title == title then entry = item break end
    end
    if not entry then
        entry = { title = title, index = #items, position = 0, duration = duration }
        items[#items + 1] = entry
    end
    entry.position = mp.get_property_number("time-pos", 0)
    entry.duration = duration
    current = entry
    write()
end

local function finish(reason)
    if current and reason == "eof" then
        current.position = current.duration
    end
    write()
end

mp.register_event("file-loaded", record)
mp.register_event("seek", record)
mp.register_event("playback-restart", record)
mp.register_event("end-file", function(e) finish(e.reason) end)
mp.register_event("shutdown", function() finish("quit") end)
mp.observe_property("pause", "bool", function(_, paused)
    if paused then record() end
end)
mp.observe_property("force-media-title", "string", record)
