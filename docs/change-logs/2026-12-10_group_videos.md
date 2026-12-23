# 2026-12-10 — Group video links

Groups can now hold **video links** (YouTube, Vimeo, Facebook, TikTok,
Instagram, or any other http(s) URL) next to the photo gallery. Nothing is
uploaded — a video is only a link. Code: `src/videos/`. Responses are wrapped
as `{ "data": … }` like everywhere else.

## Endpoints

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| `GET` | `/groups/:id/videos` | Any approved member | Newest first → `{ videos: [...] }` |
| `POST` | `/groups/:id/videos` | Owner / admin | JSON body, returns the updated list |
| `DELETE` | `/groups/:id/videos/:videoId` | Owner / admin | `videoId` = the video's `_id`; returns the updated list |

The permissions are the same as for photos.

### POST body

```json
{
  "url": "https://youtu.be/dQw4w9WgXcQ",
  "title": "Sunday final highlights",
  "description": "Goals from the 3–2 win"
}
```

`title` (≤150) and `description` (≤1000) are optional.

### Video item

```json
{
  "_id": "…",
  "groupId": "…",
  "provider": "youtube",
  "videoId": "dQw4w9WgXcQ",
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "embedUrl": "https://www.youtube.com/embed/dQw4w9WgXcQ",
  "thumbnailUrl": "https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  "title": "Sunday final highlights",
  "description": null,
  "addedBy": "…",
  "createdAt": "…"
}
```

| provider | embedUrl | thumbnailUrl |
| --- | --- | --- |
| `youtube` (watch, youtu.be, shorts, embed, live) | yes | yes |
| `vimeo` | yes | null |
| `facebook` | yes (video plugin) | null |
| `tiktok` | yes if the URL has `/video/<id>`; null for `vm.tiktok.com` short links | null |
| `instagram` (reel / p / tv) | yes | null |
| `other` | null, so open `url` in the browser | null |

If `embedUrl` is null, the client should open `url` in the browser. If
`thumbnailUrl` is null, it should show a provider icon.

## Rules

- Only `http`/`https` links are accepted. Anything else (`javascript:`,
  `data:`, a YouTube channel link with no video id, …) gets `400`.
- YouTube links are normalised to `watch?v=<id>`, so adding the same clip again
  in another URL form gets `409`.
- At most **100** videos per group (`MAX_VIDEOS_PER_GROUP`). This cap is
  separate from the photo gallery cap.
- Deleting a group also deletes its videos. `DELETE /groups/:id` now returns
  `deleted.videos` too.
