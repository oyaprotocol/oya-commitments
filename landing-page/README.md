# Oya Node landing page

The build reads GitHub’s latest release once and writes the version, UTC release date, two archive links, checksum link and matching setup guides into HTML. Visitors can use the page with JavaScript disabled. The theme switcher applies a saved preference before the stylesheet loads. With scripts disabled, the site follows the device theme.

## Preview

From the repository root, use Node.js 24 and Python 3. The tests run offline. The build needs access to the public GitHub API.

```sh
node --test landing-page/release.test.mjs
node landing-page/build.mjs
python3 -m http.server 8000 --bind 127.0.0.1 --directory landing-page/public
```

Open [the local preview](http://127.0.0.1:8000/). Edit `index.template.html` or `assets/` and rerun the build to refresh the generated `public/` directory.

The site serves Latin Lato weights 400, 700 and 900 from [@fontsource/lato 5.3.1](https://www.npmjs.com/package/@fontsource/lato/v/5.3.1). Keep the [SIL Open Font License](assets/fonts/OFL.txt) with the WOFF2 files.

## Publish

After merging, choose **GitHub Actions** in [Settings → Pages](https://github.com/oyaprotocol/oya-commitments/settings/pages). Run **Actions → Node landing page → Run workflow** on `main`. Open the deployment URL and check both downloads and the release notes.

Changes to the site, its workflow or the shared release helper on `main` trigger a rebuild. Once Pages is enabled, **Release node** also calls **Node landing page** after publishing and verifying a release. It passes the verified tag. Previews skip this step.

The build requires a stable `node-vMAJOR.MINOR.PATCH` release and its uploaded `oya-node-vMAJOR.MINOR.PATCH.tar.gz` archive. A failed lookup or a mismatch with the verified tag stops the build before deployment. If the site fails after a release, resolve the issue and rerun **Node landing page** on `main`. The release is already public.
