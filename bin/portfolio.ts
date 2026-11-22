import * as cdk from 'aws-cdk-lib'
import { CONFIG } from '../lib/config'

const app = new cdk.App()

// Later tasks pass this to each stack.
export const env: cdk.Environment = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: CONFIG.region,
}

// No stacks yet.
app.synth()
