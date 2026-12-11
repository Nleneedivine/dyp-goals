# GOALS / DYP Refresh Roadmap

- [x] Add supplied brand assets, favicon, and teal semantic design system
- [x] Refresh shared header, footer, login, and home experience
- [x] Add secure form-builder database schema and public submission model
- [x] Build admin forms list and drag-and-drop editor with AI drafting
- [x] Build public no-login form experience with interaction tracking
- [x] Build per-form analytics with responses and CSV export
- [x] Add routes and featured forms to the home experience
- [x] Complete responsive pass and verify mobile, tablet, and desktop
- [x] Validate build, security permissions, and primary user flows

## Resource & AI Usage activation
- [x] Verify current main, linked backend, migration state, and prerequisites
- [ ] Apply missing migrations 0007–0009 in order and verify history/schema — blocked: the supported tool requires new migration SQL or a new source file and cannot run existing pending entries alone
- [ ] Deploy admin usage and all nine metered AI functions from current main — blocked until migrations apply safely
- [ ] Run safe activation tests with isolated fixtures and clean up test data — isolated suite passed; live tests blocked by migrations
- [ ] Verify admin and participant usage pages with real backend data — blocked by migrations
- [x] Run available build, lint, type-check, and tests; record audit results
