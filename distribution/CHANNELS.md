# Distribution channels

Every place LibreDB Studio can be obtained from, generated from [`channels.yaml`](channels.yaml) by `bun run distribution:matrix`; do not edit the marked regions by hand.
How to install through a channel is in its Guide link, or, for a catalog listing its Guide does not name, on the listing itself.
A `pending` channel has a submission or first listing in progress, or a listing waiting to come back, and a `deprecated` one was closed or declined.
Platform counts cover live channels only and count a channel once per platform it serves, so they overlap.

<!-- BEGIN:CHANNEL-SCORECARD -->

## Coverage snapshot

**81 channels · 69 live · 11 pending · 1 deprecated**

Live channels by platform: **Linux 12 · macOS 4 · Windows 6 · Container 20 · Kubernetes 6 · Cloud 29**

| Category | Live | Pending | Deprecated |
| --- | ---: | ---: | ---: |
| Registries & releases | 2 | 0 | 0 |
| Containers | 3 | 0 | 0 |
| Kubernetes & operators | 5 | 1 | 0 |
| Package managers | 7 | 2 | 1 |
| OS / desktop packages | 4 | 3 | 0 |
| PaaS catalogs (listed) | 39 | 2 | 0 |
| Deploy recipes | 5 | 1 | 0 |
| Cloud marketplaces | 4 | 2 | 0 |

<!-- END:CHANNEL-SCORECARD -->

## All channels

<!-- BEGIN:CHANNEL-TABLE -->

| Channel | Category | Platform | Status | Updates | Guide |
| --- | --- | --- | --- | --- | --- |
| [GitHub Releases](https://github.com/libredb/libredb-studio/releases) | Registries & releases | Linux, macOS, Windows | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [npm @libredb/studio](https://www.npmjs.com/package/@libredb/studio) | Registries & releases | Linux, macOS, Windows | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Docker image (GHCR)](https://github.com/libredb/libredb-studio/pkgs/container/libredb-studio) | Containers | Container | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Docker Hub mirror](https://hub.docker.com/r/libredb/libredb-studio) | Containers | Container | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [TrueForge ContainerForge](https://github.com/trueforge-org/containerforge/pkgs/container/libredb-studio) | Containers | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Helm chart](https://artifacthub.io/packages/helm/libredb-studio/libredb-studio) | Kubernetes & operators | Kubernetes | live | Automated, every release | [docs/HELM_CHART.md](../docs/HELM_CHART.md) |
| [OperatorHub / OpenShift](https://operatorhub.io/operator/libredb-studio-operator) | Kubernetes & operators | Kubernetes | live | Automated PR, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Rancher Partner Charts](https://www.suse.com/pcsc/viewVersionPage?versionID=26969) | Kubernetes & operators | Kubernetes | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [TrueCharts](https://truecharts.org/charts/stable/libredb-studio/) | Kubernetes & operators | Kubernetes | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [ZopDev Helm Charts](https://helm.zop.dev) | Kubernetes & operators | Kubernetes | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Rancher UI extension](https://github.com/rancher/partner-extensions) | Kubernetes & operators | Kubernetes | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Chocolatey](https://community.chocolatey.org/packages/libredb-studio) | Package managers | Windows | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [FlatPark (Flatpak)](https://flatpark.org/) | Package managers | Linux | live | Manual, every release | [packaging/flatpark/README.md](../packaging/flatpark/README.md) |
| [Homebrew tap](https://github.com/libredb/homebrew-tap) | Package managers | Linux, macOS | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Omapak (Flatpak)](https://omapak.org/apps/org.libredb.Studio) | Package managers | Linux | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Scoop](https://github.com/ScoopInstaller/Extras/blob/master/bucket/libredb-studio.json) | Package managers | Windows | live | Manual, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Snap Store](https://snapcraft.io/libredb-studio) | Package managers | Linux | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [winget](https://github.com/microsoft/winget-pkgs/tree/master/manifests/l/LibreDB/Studio) | Package managers | Windows | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [AUR](https://aur.archlinux.org/packages/libredb-studio-bin) | Package managers | Linux | pending | Automated, every release | [packaging/aur/README.md](../packaging/aur/README.md) |
| [nixpkgs](https://github.com/NixOS/nixpkgs) | Package managers | Linux | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| Flathub | Package managers | Linux | deprecated | — | [packaging/flatpak/README.md](../packaging/flatpak/README.md) |
| [Desktop app (AppImage, .deb)](https://github.com/libredb/libredb-studio/releases/latest) | OS / desktop packages | Linux | live | Automated, every release | [desktop/README.md](../desktop/README.md) |
| [AppImageHub](https://github.com/libredb/libredb-studio/releases/latest) | OS / desktop packages | Linux | live | Manual, on demand | [desktop/README.md](../desktop/README.md) |
| [Linux .deb / .rpm](https://github.com/libredb/libredb-studio/releases/latest) | OS / desktop packages | Linux | live | Automated, every release | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [VS Code extension](https://marketplace.visualstudio.com/items?itemName=libredb.libredb-studio) | OS / desktop packages | Linux, macOS, Windows | live | Automated, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Desktop app (macOS)](https://github.com/libredb/libredb-studio/releases/latest) | OS / desktop packages | macOS | pending | Automated, every release | [desktop/README.md](../desktop/README.md) |
| [Open VSX](https://open-vsx.org/extension/libredb/libredb-studio) | OS / desktop packages | Linux, macOS, Windows | pending | Automated, on demand | [vscode-extension/RELEASING.md](../vscode-extension/RELEASING.md) |
| [Desktop app (Windows)](https://github.com/libredb/libredb-studio/releases/latest) | OS / desktop packages | Windows | pending | Automated, every release | [desktop/README.md](../desktop/README.md) |
| [Arcane templates](https://registry.getarcane.app/templates/libredb-studio/) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [CapRover auto-connect](https://github.com/caprover/one-click-apps) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/caprover/README.md](../deploy/caprover/README.md) |
| [CapRover official](https://github.com/caprover/one-click-apps) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/caprover/README.md](../deploy/caprover/README.md) |
| [CasaOS App Store](https://github.com/IceWhaleTech/CasaOS-AppStore) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Cloudgate](https://cgt.octabyte.io/templates/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Cosmos servapp marketplace](https://github.com/azukaar/cosmos-servapps-official) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/cosmos/README.md](../deploy/cosmos/README.md) |
| [Dawlify](https://dawlify.com/templates/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Dokku plugin](https://dokku.com/docs/community/plugins/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Dokploy template catalog](https://templates.dokploy.com) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/dokploy/README.md](../deploy/dokploy/README.md) |
| [Easypanel template catalog](https://easypanel.io/templates/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [FygoOS](https://www.reddit.com/r/FygoOS/comments/1yxwpd4/fygoos_update_notes_20261231) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Home Assistant](https://github.com/libredb/home-assistant-apps) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [HomelabARR](https://homelabarr.com/apps/libredb-studio) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Hostim](https://hostim.dev/docs/templates/libredb-studio/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [IceStore (ZimaOS, CasaOS)](https://icestore.app/app/libredb-studio/) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Kubero template catalog](https://www.kubero.dev/templates) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/kubero/README.md](../deploy/kubero/README.md) |
| [Levelrail](https://levelrail.com/templates/libredb-studio/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [LitePod](https://templates.litepod.sh/t/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [nibrun](https://nibrun.com/apps/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Nodion](https://www.nodion.com/en/deploy/libredb-studio/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Noust](https://noust.dev/recipes#libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [1Panel community store](https://github.com/okxlin/appstore/tree/localApps/apps/libredb-studio) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Pethost](https://pethost.dev/templates/libredb-studio/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Portainer templates (as93)](https://portainer-templates.as93.net) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [ProxMenux](https://github.com/MacRimi/ProxMenux/blob/main/oci/catalog/apps/libredb-studio.json) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Proxmox VE and Incus Helper-Scripts](https://community-scripts.org/scripts/libredbstudio) | PaaS catalogs (listed) | Linux | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Railway one-click template](https://railway.com/deploy/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [deploy/railway/PUBLISH.md](../deploy/railway/PUBLISH.md) |
| [Railyard template catalog](https://railyard.run/templates/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Runtipi store](https://github.com/libredb/runtipi-appstore) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Sealos App Store template](https://sealos.io/products/app-store/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Servera templates](https://github.com/servera-build/servera) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [TrueNAS SCALE apps](https://apps.truenas.com/catalog/libredb-studio_community/) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Umbrel App Store](https://apps.umbrel.com/app/libredb-studio) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Umbrel community store](https://github.com/libredb/umbrel-app-store) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Unraid Community Apps](https://ca.unraid.net/apps/libredb-studio-0a5x41a1cy1kay) | PaaS catalogs (listed) | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Weeny Cloud](https://weeny.cloud/deploy/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [xCloud](https://xcloud.host/libredb-studio-hosting/) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [YunoHost](https://apps.yunohost.org/app/libredb_studio) | PaaS catalogs (listed) | Linux | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Zenith Hosting](https://zenith.hosting/apps/libredb-studio) | PaaS catalogs (listed) | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [aaPanel app store](https://github.com/aaPanel/appstore) | PaaS catalogs (listed) | Container | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Portainer app templates](https://github.com/portainer/templates) | PaaS catalogs (listed) | Container | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [DDEV add-on](https://addons.ddev.com/addons/libredb/ddev-libredb-studio) | Deploy recipes | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Dev Container Feature](https://github.com/libredb/devcontainer-features/tree/main/src/libredb-studio) | Deploy recipes | Container | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Fly.io launch config](https://github.com/libredb/libredb-studio/blob/main/fly.toml) | Deploy recipes | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Koyeb deploy button](https://github.com/libredb/libredb-studio/tree/main/deploy/koyeb) | Deploy recipes | Cloud | live | Manual, on demand | [deploy/koyeb/README.md](../deploy/koyeb/README.md) |
| [Render Blueprint](https://github.com/libredb/libredb-studio/blob/main/render.yaml) | Deploy recipes | Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Self-hosted cookbook](https://github.com/tborychowski/self-hosted-cookbook) | Deploy recipes | Container | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-tsahkrgdqpnws) | Cloud marketplaces | Cloud | live | Manual, on demand | [deploy/aws/README.md](../deploy/aws/README.md) |
| [Azure Marketplace](https://marketplace.microsoft.com/en-us/product/libredb.libredb-studio) | Cloud marketplaces | Cloud | live | Manual, on demand | [deploy/azure/README.md](../deploy/azure/README.md) |
| [DigitalOcean Marketplace](https://marketplace.digitalocean.com/apps/libredb-studio) | Cloud marketplaces | Cloud | live | Manual, on demand | [deploy/digitalocean/README.md](../deploy/digitalocean/README.md) |
| [Google Cloud Marketplace](https://console.cloud.google.com/marketplace/product/libredb-public/libredb-studio) | Cloud marketplaces | Kubernetes, Cloud | live | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Civo Kubernetes Marketplace](https://github.com/civo/kubernetes-marketplace) | Cloud marketplaces | Kubernetes | pending | Manual, on demand | [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md) |
| [Koyeb One-Click Apps catalog](https://www.koyeb.com/deploy) | Cloud marketplaces | Cloud | pending | Manual, on demand | [deploy/koyeb/CATALOG_SUBMISSION.md](../deploy/koyeb/CATALOG_SUBMISSION.md) |

<!-- END:CHANNEL-TABLE -->

Alibaba Cloud is not pursued, and Coolify declined the submission.
