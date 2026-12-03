# ADR 0004: Direct browser uploads to Cloudinary, signed by the API

Status: Accepted (decided with the user, December 2026)

## Context

Images used to travel as base64 inside a JSON body to the API, which uploaded them to Cloudinary. That made the API's body-parser limit the real ceiling on file size, put every photo through the Render free instance (512 MB), and doubled the bytes on the wire. The user asked for real phone photos, and then for video, neither of which belongs in a JSON body.

## Decision

The browser uploads the file straight to Cloudinary. The API mints a signature for one upload, scoped to that user's folder (`<CLOUDINARY_FOLDER>/<userId>`) and a timestamp, and then records what landed after checking it is really ours. Image cap 10 MB (Cloudinary's free-plan limit). Video, when it ships, uses the same route with the video resource type and a 100 MB cap.

No unsigned upload preset: it would put an upload permission for the user's Cloudinary account in public JavaScript, and anyone could spend the free plan's 25 monthly credits.

## Consequences

- File size is limited by Cloudinary's plan, not by our parser, and the API never buffers a photo or a video.
- A leaked signature can only write inside one user's folder, and only for about an hour.
- `register` has to verify the URL and the public id, and takes the size from the CDN, because the browser's numbers are a claim, not evidence.
- The base64 route stays for tests and for clients that cannot upload directly; it keeps a larger JSON body limit, which is now the only reason that limit exists.
