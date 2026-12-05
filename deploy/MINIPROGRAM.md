# 零点波动 · 微信小程序

品牌定位：个人数据轨迹观察与折线图记录，不用于企业、商业或投资顾问服务。

## 微信公众平台资料

- 小程序名称：`零点波动`
- 头像：`brand/zero-point-wave-avatar.png`
- 简介：记录和整理个人关注的折线类图文数据变化、动态轨迹观察笔记，用于个人技术学习与兴趣探索，不含企业、商业及投资顾问服务。
- 导航与项目名称：已在 `app.json`、`project.config.json` 和各页面标题中统一为“零点波动”。

## 当前状态

- 小程序品牌名称为 `零点波动`，底部有四个 Tab：SOX、NDX、美股市值前十五、AI主线。
- 四个 Tab 页分别是 `pages/index`（SOX）、`pages/ndx`（NDX）、`pages/top10`（美股市值前十五）、`pages/ai`（AI主线）。个股详情 `pages/detail` 不是 Tab。
- 开发者工具和手机使用的接口根地址都写在 `wechat-miniprogram/config.js`：`localApiBase` 给开发者工具，`productionApiBase` 给体验版和正式版。改地址只改这个文件。
- 手机体验版必须使用公网 `https://` 域名，不能直接请求电脑或服务器的 IP。微信公众平台里的 request 合法域名以 `productionApiBase` 为准。

## 必须准备的资源

1. 阿里云账号完成个人实名认证。
2. 轻量应用服务器：Ubuntu 22.04，建议至少 2 核 1 GiB。
3. 一个可管理 DNS 的域名。
4. 微信公众平台中给请求域名配置 HTTPS 证书。

中国大陆节点通常需要域名 ICP 备案。没有备案域名时，可以先选择伦敦等海外节点，缺点是国内访问延迟更高。

## 服务器配置

在轻量应用服务器防火墙中只放行：

- `22/tcp`：SSH
- `80/tcp`：证书签发和 HTTP 跳转
- `443/tcp`：微信小程序 HTTPS

不要向公网开放 `11111` 和 `8787` 端口。

如果使用 1 GiB 内存实例，先创建 1 GiB swap，避免 Futu OpenD 和 Node.js 同时运行时内存不足。

```bash
sudo fallocate -l 1G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 部署后端

先把域名 A 记录解析到服务器公网 IP，再在项目根目录执行 `deploy/deploy.ps1`。脚本会询问服务器公网 IP、SSH 用户，以及已经解析到该服务器的域名。也可以直接传参：

```powershell
.\deploy\deploy.ps1 -ServerIP "服务器公网IP" -Domain "已解析到该服务器的域名" -SSHUser root
```

部署脚本会安装 Node.js、Python、Nginx、Certbot、Futu OpenD，并启动后端。Futu OpenD 首次登录需要在服务器终端中扫码，脚本会停在对应步骤等待。

小程序实际请求的接口根地址以 `wechat-miniprogram/config.js` 为准，不在本文重复。

## 小程序配置

后端 HTTPS 可用后，只在 `wechat-miniprogram/config.js` 里填写接口根地址：

- `localApiBase`：微信开发者工具
- `productionApiBase`：手机体验版和正式版

然后在微信公众平台：

1. 进入 `开发管理`。
2. 打开 `开发设置`。
3. 在 `服务器域名` 的 `request 合法域名` 中添加 `wechat-miniprogram/config.js` 里 `productionApiBase` 对应的 `https://` 域名。
4. 在微信开发者工具中重新编译。
5. 上传代码，提交体验版，并把你的微信号添加为体验成员。

## 个人主体说明

个人主体小程序可以先作为体验版自用，但证券行情类功能公开上架通常会涉及类目和资质审核。正式公开前需要先检查微信公众平台对金融、证券类目的要求。
