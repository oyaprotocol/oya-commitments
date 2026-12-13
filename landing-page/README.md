# Oya Node landing page

Serve `public/` as a static site. From the repository root, run these commands with Node.js 24 and Python 3.

```sh
node --test landing-page/release.test.mjs
python3 -m http.server 8000 --bind 127.0.0.1 --directory landing-page/public
```

Open [the local preview](http://127.0.0.1:8000/) and check both download buttons. On each visit, the page requests GitHub’s latest release. A stable `node-vMAJOR.MINOR.PATCH` tag and its uploaded `oya-node-vMAJOR.MINOR.PATCH.tar.gz` archive enable direct downloads. The checksum and setup links follow the same tag. Without JavaScript or a matching response, the download and checksum links open GitHub’s latest release and the setup links use `main`.

## Publish

In [Settings → Pages](https://github.com/oyaprotocol/oya-commitments/settings/pages), choose **GitHub Actions** as the source. Run **Actions → Node landing page → Run workflow** on `main` and open the deployment URL. Confirm that the buttons download the node archive and that the checksum link opens its release notes.

Subsequent changes to the site or its workflow on `main` deploy automatically. Node releases appear on the next page load without rebuilding the site.
