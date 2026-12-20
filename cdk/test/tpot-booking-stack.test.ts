import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { TpotBookingStack } from '../lib/tpot-booking-stack';

describe('TpotBookingStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new TpotBookingStack(app, 'TestStack', {
      env: { account: '123456789012', region: 'us-east-1' },
    });
    template = Template.fromStack(stack);
  });

  test('synthesizes without error', () => {
    expect(template).toBeDefined();
  });

  test('creates BookingTable with GSI', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'TpotBookingTable',
      KeySchema: [{ AttributeName: 'bookingId', KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'instanceType-status-index',
          KeySchema: [
            { AttributeName: 'instanceType', KeyType: 'HASH' },
            { AttributeName: 'status', KeyType: 'RANGE' },
          ],
        },
      ],
    });
  });

  test('creates NotificationConfigTable', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'TpotNotificationConfigTable',
      KeySchema: [{ AttributeName: 'configId', KeyType: 'HASH' }],
    });
  });

  test('creates API Gateway REST API', () => {
    template.hasResourceProperties('AWS::ApiGateway::RestApi', {
      Name: 'TpotBookingApi',
    });
  });

  test('creates Lambda authorizer function', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'tpot-booking-authorizer',
      Runtime: 'python3.12',
    });
  });

  test('creates API handler Lambda', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'tpot-booking-api-handler',
      Runtime: 'python3.12',
    });
  });

  test('creates capacity poller Lambda', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'tpot-booking-capacity-poller',
      Runtime: 'python3.12',
    });
  });

  test('creates deployer Lambda', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'tpot-booking-deployer',
      Runtime: 'python3.12',
    });
  });

  test('creates S3 bucket for frontend', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'tpot-booking-frontend-123456789012-us-east-1',
    });
  });

  test('creates CloudFront distribution', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: {
        DefaultRootObject: 'index.html',
      },
    });
  });

  test('creates SNS topic', () => {
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'TpotBookingNotifications',
    });
  });

  test('has expected outputs', () => {
    template.hasOutput('ApiUrl', {});
    template.hasOutput('CloudFrontDomain', {});
    template.hasOutput('BookingTableName', {});
    template.hasOutput('NotificationConfigTableName', {});
    template.hasOutput('NotificationTopicArn', {});
    template.hasOutput('FrontendBucketName', {});
  });

  test('creates EventBridge schedule rule for capacity poller', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      Name: 'tpot-booking-capacity-poller-schedule',
      ScheduleExpression: 'rate(1 minute)',
    });
  });

  test('poller role has lambda:InvokeFunction permission for deployer', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const pollerPolicy = Object.values(policies).find(
      (p: any) => p.Properties.PolicyName && p.Properties.PolicyName.startsWith('CapacityPollerRole'),
    ) as any;
    expect(pollerPolicy).toBeDefined();
    const statements = pollerPolicy.Properties.PolicyDocument.Statement;
    const invokeStatement = statements.find(
      (s: any) => s.Action === 'lambda:InvokeFunction',
    );
    expect(invokeStatement).toBeDefined();
    expect(invokeStatement.Effect).toBe('Allow');
  });

  test('creates EC2 instance profile for SSM', () => {
    template.hasResourceProperties('AWS::IAM::InstanceProfile', {
      InstanceProfileName: 'tpot-bench-ec2-profile',
    });
  });

  test('orphan cleaner covers every region a booking can launch in', () => {
    const fns = template.findResources('AWS::Lambda::Function');
    const env = (name: string) =>
      (Object.values(fns).find((f: any) => f.Properties.FunctionName === name) as any)
        .Properties.Environment.Variables;
    const poller = env('tpot-booking-capacity-poller');
    const cleanerRegions = env('tpot-booking-orphan-cleaner').REGIONS.split(',');
    const groupRegions = (poller.REGION_GROUPS as string)
      .split(';')
      .flatMap((g) => g.split('=')[1].split(','));
    expect(groupRegions).toEqual(expect.arrayContaining(['ap-northeast-1', 'eu-west-2']));
    for (const r of groupRegions) expect(cleanerRegions).toContain(r);
    // Legacy bookings (no regionGroups) keep the original us regions.
    expect(poller.REGIONS).toBe('us-east-1,us-east-2,us-west-2');
    expect(env('tpot-booking-api-handler').REGION_GROUPS).toBe(poller.REGION_GROUPS);
  });
});
