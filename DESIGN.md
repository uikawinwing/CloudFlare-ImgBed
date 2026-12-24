---
version: alpha
colors:
  background: "#f1f5f1"
  sidebar: "#e8eee8"
  surface: "rgba(255, 255, 255, .94)"
  text: "#1d2b24"
  muted: "#526359"
  accent: "#3d6952"
  success: "#216547"
  danger: "#a52f3e"
typography:
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', sans-serif"
rounded:
  small: "10px"
  medium: "14px"
  large: "18px"
omitted:
  - section: spacing
    reason: "Existing account stylesheet is the runtime source of layout spacing."
---

## Overview

CloudFlare ImgBed is a Chinese administration workspace for managing files and site settings. `frontend-dist/theme.css` and `frontend-dist/account/unified.css` define the effective light and dark themes; `account.css` supplies the shared layout and controls. New settings pages reuse their tokens, rounded panels, and system-font layout.

## Colors

Light mode uses a pale sage canvas, a slightly deeper sidebar, and white panels. Nested channel cards and empty states use a soft sage fill. Use deep green for primary actions and white for text on those actions. Current navigation and tabs use a pale green fill, dark green text, and an accent line. Green success text and rose danger text mark outcomes and destructive actions. Dark mode uses a #121212 background, #1a1a1a surfaces, and #f5f5f5 text. Its accent is #a3bfa9, with #b9d0be on hover and #18271e text on accent fills.

`frontend-dist/theme.css` owns the runtime palette, including the surfaces, accent states, current-item colors, and `--app-control-border`. Public pages consume the palette directly. `frontend-dist/account/unified.css` maps it to shared workspace variables, `frontend-dist/preview-style.css` applies it to workspace navigation, and `frontend-dist/account/storage-settings.css` applies it to native settings. This document records the palette used by these stylesheets.

Use `--app-on-accent` for text and icons on accent fills, including hover states. Keep normal-size helper and status text at 4.5:1 or higher on its surface. In light mode, use the stronger control border where a field boundary identifies the input. Keep panel dividers quieter. Use the opaque accent for keyboard focus outlines, and let native controls follow the active theme’s color scheme.

## Typography

Use the existing system font stack so Simplified Chinese labels stay stable without a remote font dependency. Headings are concise and task-focused.

The welcome greeting and poem use the locally hosted `Welcome WenKai` face, a WOFF2 web subset of LXGW WenKai Regular v1.530. `frontend-dist/welcome/welcome.css` owns the font face and reading styles; the asset and upstream SIL Open Font License live in `frontend-dist/welcome/fonts/`. The subset covers the characters in `frontend-dist/index.html` and must be regenerated with fontTools when welcome copy changes. Keep navigation in the system UI stack and the brand in its existing vector artwork. Welcome text uses the strong text color, a soft theme-background shadow, and a blurred theme-background scrim behind the copy for separation from bright wallpaper; the vector heading receives its shadow through the surrounding wrapper so the logo mask does not clip it.

The Charatopia brand uses the serif English vector wordmark at `frontend-dist/brand/charatopia-wordmark.svg`, with no Chinese subtitle inside the logo. Its paths follow the supplied artwork; the PNG remains the authoring reference, while the browser renders opaque vector outlines to keep fine strokes clear at navigation and heading sizes. `frontend-dist/theme.css` owns its shared mask treatment: the transparent asset follows the surrounding text color in light and dark themes. Public navigation, the account sidebar, and the welcome heading share this artwork; the heading retains its semantic text, and site names remain available to assistive technology. A 4:1 display area removes transparent padding while preserving the letter descenders. Existing Chinese welcome copy is separate from the logo and remains unchanged.

## Layout

The account sidebar owns navigation on large screens. Content uses the existing `.page-section` width and becomes a single column below 720px. Settings sections are grouped by external service or operational purpose, rather than by implementation details.

Embedded Maintenance Tools center the toolbar and dashboard on a shared 1160px maximum width. Summary values sit next to their icons, distribution labels start next to their color markers, and counts align at the end of each row. The dashboard retains its single-column layout on narrow screens. `frontend-dist/account/legacy-embedded.css` owns this layout.

The retired CharInfo route uses a single reading column with links to the current editor and album management. Keep legacy-draft recovery in its own section below a hairline divider. Let the document scroll naturally on phones.

## Shapes

Reuse `--radius-sm`, `--radius-md`, and `--radius-lg` from `frontend-dist/account/account.css`. New controls follow the existing button, form field, toast, and dialog patterns.

The CharInfo retirement notice uses flat sections and shared public buttons, without recreating editor controls, previews or nested panels.

## Components

Sensitive values are masked by default and use a local reveal control. Save uses server-confirmed feedback; unsaved settings use the existing app dialog treatment before navigation.

The workspace wordmark links to All Files and follows the same in-app navigation as My Files. Public wordmarks use the configured brand link. New Discord users read the public terms on a single, scrollable reading page before confirming registration with an unchecked checkbox and an explicit action. Returning users sign in directly.

The sidebar and settings tabs list the same native settings in the same order. Maintenance tools remain a separate sidebar destination. After an administrator opens settings, load sibling configuration in the background and reuse recent server responses while the settings area is open. Website settings and welcome wallpapers share a response. Loading and error states keep the tabs available. Load the management token list on entry to Security & Automation, since the endpoint also removes expired tokens.

On narrow screens, ordinary action buttons keep their content width and wrap as a group instead of expanding to fill spare space. Keep the established touch height. Equal-width navigation segments and paired dialog confirmation actions retain their existing layout.

The welcome page uses a full-viewport wallpaper, a transparent 64px fixed header, and copy anchored at the lower left. Its greeting and four-stanza welcome text use the reading face defined under Typography, with a hairline rule beside the text. Discover is the contrasting square primary link. My Albums and the character editor use underlined secondary links. Sign-in, upload and a direct editor shortcut remain in the header on phones. `welcome/welcome.css` owns this page-specific composition and typography, using the shared theme colors and original vector wordmark. Phone layouts remain left-aligned, retain space above the copy for the wallpaper, and scroll naturally. Existing wallpaper queues, crop positions, opacity, and custom site branding keep their existing owners.

Welcome-page wallpapers use the existing native settings shell, fields, save feedback, and unsaved-change dialog. Their ordered queue is independent of workspace wallpaper settings. Administrators can adjust desktop and phone crop positions separately; the welcome page retains its theme-aware text overlay and pauses automatic changes when the page is hidden or reduced motion is requested.

Website settings use that same native shell and only expose controls consumed by the current pages. Brand names, titles, icons, logo links, and public file link prefixes are owned by `frontend-dist/site-config.js`; page entry points load `site.js`, while dynamic headings and titles use the shared APIs. Channel selection uses a native select with the operating system's popup behavior. Workspace wallpaper playback shares `frontend-dist/wallpaper-player.js` with the welcome page, retaining separate settings and existing millisecond units for workspace intervals.

Security settings reuse the native shell for active moderation, upload location records, file access, and management API tokens. The interface explains Discord sign-in and excludes legacy password and session controls. Review service credentials stay masked; only the selected service's credential is shown. Token creation is optional, displays the complete token only after successful creation, and keeps creation and revocation separate from saving site policies. Whitelist wording makes clear that it affects public access to all files.

The standalone editor at `/editor/` shares its canvas and tools with SillyTavern's embedded full editor. The welcome page and the workspace sidebar link directly to it. The editor has its own full-screen layout. SillyTavern handles quick creation and writes to the active chat and worldbook.

ImgBed's `/charinfo/` is a read-only transition page using shared public navigation and theme tokens. `frontend-dist/charinfo/retired.css` owns its narrow reading layout. It links to the current editor and album management and offers an explicit download of the original browser-local draft without editing, uploading or deleting it. Legacy worldbook URLs lead to the same page. The old editor stylesheet and profile modules are not loaded by this page.

Album management and popup selection reuse the account workspace's existing controls, dialogs and feedback. Ordinary action buttons retain their content width on mobile. The album identity field remains minimal association metadata required by the gallery feed, not a profile form. Explain that connecting returns a public gallery reference and that the user must preview and save in ST. Preserve the private same-origin account operations and server ownership checks; manual URL copy remains available when a browser cannot retain the opener.

The editor upload authorization page at `/charinfo-upload/connect` reuses public navigation, theme tokens and a single reading column. It displays the server-verified ST origin and current account before enabling explicit consent. Explain upload/gallery public-link access, the limited media permissions, the fixed 24-hour deadline and revocation without deleting files. Keep long origins wrapping and all actions keyboard accessible. The companion iframe is hidden transport, not another profile editor; errors keep the user's draft in ST and never silently switch upload methods.

Marked NSFW previews share a strong blur and a centered, high-contrast NSFW label in both themes. Activating a marked preview reveals it in place before it can open a media viewer or gallery.

## Do's and Don'ts

Do explain what an administrator controls in plain Chinese. Do preserve clear loading, error, and empty states. Do not add a second design-token system, store sensitive settings in browser storage, or expose retired storage providers as configurable options.
