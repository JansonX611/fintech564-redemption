# 基金赎回查验系统部署

本地演练和 Sepolia 使用同一份 `RedemptionVerifier.sol`。部署交易在创建合约时登记四个角色和第一版规则。每个需要出售证券的演示批次随后有两笔业务交易，分别核验选价和应付款。

## 1. 本地演练

在解压后的 `fintech564-redemption` 目录打开 PowerShell。项目使用 Node.js 22.23.3 和 Yarn 4.13.0 验证。

```powershell
corepack.cmd yarn install --immutable
corepack.cmd yarn test
corepack.cmd yarn deploy:local
```

首次安装需要下载依赖。测试用两份机构签名报价和一份托管银行签名确认重演同一批次。交易商 A 报 998,120 美元，B 报 997,900 美元。最终应付 998,120 美元，参考价差 1,880 美元。测试还覆盖报价过期、签名不符和部分交割。

最后一条命令使用临时本地链，回读合约代码、角色地址和规则摘要。程序结束后，这条临时链随之结束。

## 2. 部署到 Ethereum Sepolia

准备四个不同的测试钱包。平台账户发交易，需要足够的 Sepolia 测试 ETH。交易商 A、交易商 B 和托管银行在本次部署时只提供公开地址，之后分别为自己的业务记录签名。请保留你能控制的这三个测试账户。

在项目目录的 PowerShell 中输入 Sepolia RPC 地址和三个机构公开地址。

```powershell
$env:SEPOLIA_RPC_URL = Read-Host 'Sepolia RPC URL'
$env:DEALER_A_ADDRESS = Read-Host 'Dealer A public address'
$env:DEALER_B_ADDRESS = Read-Host 'Dealer B public address'
$env:CUSTODIAN_ADDRESS = Read-Host 'Custodian public address'
```

确认三个地址分别对应正确的机构。准备好发布时执行下面整段。只在本机的遮蔽提示框输入平台**测试钱包**的私钥，格式为 0x 加 64 个十六进制字符。脚本从该私钥确定平台地址。

```powershell
$platformSecret = Read-Host 'Platform test wallet private key' -AsSecureString
try {
    $env:SEPOLIA_PLATFORM_KEY = [System.Net.NetworkCredential]::new('', $platformSecret).Password
    corepack.cmd yarn deploy:sepolia
} finally {
    Remove-Item Env:\SEPOLIA_PLATFORM_KEY -ErrorAction SilentlyContinue
    $platformSecret.Dispose()
}
```

程序在发送交易后打印合约地址和部署交易链接，随后检查回执、链上代码、四个钱包角色和规则摘要。若已打印交易哈希但程序中断，先在 Sepolia Etherscan 查询这笔交易。再次运行部署命令会发起一次新的部署。

## 3. 部署后的验收

1. 保存 Sepolia 合约地址和部署交易链接。
2. 对同一赎回批次，由平台分别提交两家交易商签署的报价和托管银行签署的交割确认。保存两笔成功的 Sepolia 业务交易链接。部署命令仅负责创建合约，这两笔交易需另外提交。
3. 将公开合约地址和这两笔交易接入投资者网页，再通过 GitHub 将前端发布到 Vercel。网页应区分链上“应付款已核验”和链下银行付款回执。当前包包含合约、测试和部署脚本，前端属于后续交付。

本版使用同一参考价格快照、一名赎回者和全部靠卖出证券补足现金的场景。完整规则在 `rules/v1.txt`。两家报价相同时，演示选 A。批次状态到“应付款已核验”为止，实际银行划款在链下办理。
