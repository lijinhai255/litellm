# Project integrations

The user approved adding a project integration page to their fork of LiteLLM and requested English and Chinese. The baseline is the deployed v1.111.1 tag. The implementation lives in the dashboard and reuses virtual keys and their metadata. Enterprise project APIs and licensing remain unchanged.

Each row represents one application key and environment. Existing metadata.application and metadata.purpose are recognized. The form stores a client default in metadata.default_model while preserving unrelated metadata. Permission lists, key budgets, expiry and last activity come from the existing key API. Saving a client default does not change deployed application configuration or gateway permissions. Examples use an environment variable for the application key and never print the stored token hash.

Implementation proceeds through metadata and configuration helpers with focused unit tests, a native dashboard route and sidebar entry, a metadata editing dialog, and English and Chinese resources through the existing language selector. Read-only administrators can inspect but cannot save. Queries remain scoped by the existing server authentication. Loaded-key filtering explicitly reports pagination. No model inference is needed for acceptance.

Acceptance requires focused tests for payload preservation, default validation, status, locale parity and page wiring, followed by TypeScript checking, a dashboard build, browser inspection and a code review. Commit and push to the user's fork after verification. Live deployment requires a separately verified built artifact and preserves the current gateway image and database until that step.

## Verification

The focused test run passed 35 tests across six files. Dashboard TypeScript checking, focused ESLint, and the production static build passed. The build includes the integrations route. Google Fonts was unavailable from the local build network, so the build used a cached official Inter font through Next's build-only font response override. Application font configuration was unchanged. The existing AVIF optimization warning remains.

Browser inspection of the production export used a local API fixture server. The English page rendered, filtering by a model updated the URL and narrowed the rows, and the existing account language selector switched the page to Chinese. Editing an application and environment updated the fixture row after saving. The configuration dialog used the gateway URL and an environment variable instead of a stored key. At a 1280-pixel viewport, the document width remained 1280 pixels and the table scrolled inside its own region.

Chinese translations cover this page and selected navigation labels. Other dashboard strings fall back to English. The independent source review found three issues with gateway URLs, model permission sentinels, and clearing a default. Focused regression tests cover their fixes. No confirmed high or medium severity findings remained in that review.

This is not live end-to-end acceptance. Production metadata saves, inference calls, mobile devices, screen readers, and production deployment were not exercised. No production data was changed. Before rollout, verify metadata persistence through the real gateway and the application configuration separately.
