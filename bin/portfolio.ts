import * as cdk from 'aws-cdk-lib'
import { AppsStack } from '../lib/apps-stack'
import { BaselineStack } from '../lib/baseline-stack'
import { CONFIG } from '../lib/config'
import { LongLivedStack } from '../lib/long-lived-stack'

const app = new cdk.App()

// Later tasks pass this to each stack.
export const env: cdk.Environment = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: CONFIG.region,
}

new BaselineStack(app, 'PortfolioBaseline', { env, alertEmail: process.env.ALERT_EMAIL })
new LongLivedStack(app, 'PortfolioLongLived', { env })
new AppsStack(app, 'PortfolioApps', { env })

app.synth()
