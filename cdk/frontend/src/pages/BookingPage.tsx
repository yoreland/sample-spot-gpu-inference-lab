import React, { useState, useEffect, useCallback } from 'react';
import {
  Card, Select, Button, Modal, message, Typography, Space, Descriptions, Checkbox, Table, Tag,
} from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { getStatus, createBooking, listBookings } from '../api/client';
import { REGION_GROUP_LABELS, formatRegionGroups } from '../types';
import type { Booking, DeploymentPlan, ConflictResponse, RegionGroup } from '../types';

const { Title, Text } = Typography;

// Default keeps the pre-region-group behaviour: poll the us regions only.
const DEFAULT_REGION_GROUPS: RegionGroup[] = ['us'];

const REGION_GROUP_OPTIONS = (Object.keys(REGION_GROUP_LABELS) as RegionGroup[]).map((g) => ({
  value: g,
  label: REGION_GROUP_LABELS[g],
}));

const BookingPage: React.FC = () => {
  const [plans, setPlans] = useState<DeploymentPlan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<string | undefined>();
  const [regionGroups, setRegionGroups] = useState<RegionGroup[]>(DEFAULT_REGION_GROUPS);
  const [loading, setLoading] = useState(false);
  const [conflictData, setConflictData] = useState<ConflictResponse | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);

  const loadBookings = useCallback(async () => {
    try {
      const all = await listBookings();
      setBookings(all.filter((b) => !['terminated', 'failed'].includes(b.status)));
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    loadPlans();
    loadBookings();
    const interval = setInterval(loadBookings, 10000);
    return () => clearInterval(interval);
  }, [loadBookings]);

  const loadPlans = async () => {
    try {
      const status = await getStatus();
      setPlans(status.deploymentPlans);
    } catch (err) {
      message.error('获取部署方案失败');
      console.error(err);
    }
  };

  const handleSubmit = async (confirmOverride?: boolean) => {
    if (!selectedPlan) {
      message.warning('请选择部署方案');
      return;
    }
    if (regionGroups.length === 0) {
      message.warning('请至少选择一个大区');
      return;
    }

    setLoading(true);
    try {
      await createBooking(selectedPlan, regionGroups, confirmOverride);
      message.success('预约创建成功，开始查找资源...');
      setSelectedPlan(undefined);
      setConflictData(null);
      loadBookings();
    } catch (err: unknown) {
      const error = err as Error & { data?: ConflictResponse };
      if (error.message === 'Conflict' && error.data) {
        setConflictData(error.data);
      } else {
        message.error(error.message || '创建预约失败');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleConflictConfirm = () => {
    handleSubmit(true);
  };

  const handleConflictCancel = () => {
    setConflictData(null);
  };

  return (
    <div>
      <Title level={3} style={{ marginBottom: 16 }}>创建 GPU 预约</Title>
      <Card
        style={{ maxWidth: 600, borderRadius: 8 }}
        styles={{ header: { borderBottom: '2px solid #ff9900' } }}
        title="选择部署方案"
      >
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <div>
            <Text strong>选择部署方案：</Text>
            <Select
              style={{ width: '100%', marginTop: 8 }}
              placeholder="请选择部署方案"
              value={selectedPlan}
              onChange={setSelectedPlan}
              options={plans.map((plan) => ({
                value: plan.id,
                label: `${plan.name}${plan.source === 'user' ? ' (自定义)' : ''} - ${plan.instanceType} - ${plan.description}`,
              }))}
              size="large"
            />
          </div>
          <div>
            <Text strong>启动大区（可多选，只在所选大区里抢机器）：</Text>
            <div style={{ marginTop: 8 }}>
              <Checkbox.Group
                options={REGION_GROUP_OPTIONS}
                value={regionGroups}
                onChange={(vals) => setRegionGroups(vals as RegionGroup[])}
              />
            </div>
            {regionGroups.length === 0 && (
              <Text type="danger" style={{ display: 'block', marginTop: 4 }}>
                请至少选择一个大区
              </Text>
            )}
          </div>
          <Button
            type="primary"
            size="large"
            icon={<ThunderboltOutlined />}
            loading={loading}
            onClick={() => handleSubmit()}
            block
            style={{ height: 44, fontWeight: 600 }}
          >
            一键预约
          </Button>
        </Space>
      </Card>

      <Card
        style={{ marginTop: 24, borderRadius: 8 }}
        styles={{ header: { borderBottom: '2px solid #ff9900' } }}
        title="进行中的预约"
      >
        <Table<Booking>
          rowKey="bookingId"
          size="small"
          dataSource={bookings}
          pagination={false}
          locale={{ emptyText: '暂无进行中的预约' }}
          columns={[
            {
              title: '部署方案',
              key: 'plan',
              render: (_, b) => b.deploymentPlanName || b.deploymentPlan || '-',
            },
            { title: '机型', dataIndex: 'instanceType', key: 'instanceType' },
            {
              title: '状态',
              dataIndex: 'status',
              key: 'status',
              render: (s: string) => <Tag>{s}</Tag>,
            },
            {
              title: '所选大区',
              key: 'regionGroups',
              render: (_, b) => formatRegionGroups(b.regionGroups),
            },
            {
              title: 'Region',
              dataIndex: 'region',
              key: 'region',
              render: (r?: string) => r || '-',
            },
            {
              title: 'AZ',
              dataIndex: 'az',
              key: 'az',
              render: (az?: string) => az || '-',
            },
            {
              title: '创建时间',
              dataIndex: 'createdAt',
              key: 'createdAt',
              render: (t: string) => (t ? new Date(t).toLocaleString('zh-CN') : '-'),
            },
          ]}
        />
      </Card>

      <Modal
        title="机型冲突确认"
        open={!!conflictData}
        onOk={handleConflictConfirm}
        onCancel={handleConflictCancel}
        okText="确认覆盖"
        cancelText="取消"
        okButtonProps={{ danger: true }}
      >
        {conflictData && conflictData.conflicting.length > 0 && (
          <div>
            <Text type="warning" style={{ fontSize: 14 }}>
              {conflictData.message}
            </Text>
            <Descriptions
              column={1}
              style={{ marginTop: 16 }}
              bordered
              size="small"
            >
              <Descriptions.Item label="预约ID">
                {conflictData.conflicting[0].bookingId}
              </Descriptions.Item>
              <Descriptions.Item label="机型">
                {conflictData.conflicting[0].instanceType}
              </Descriptions.Item>
              <Descriptions.Item label="当前方案">
                {conflictData.conflicting[0].deploymentPlanName}
              </Descriptions.Item>
              <Descriptions.Item label="状态">
                {conflictData.conflicting[0].status}
              </Descriptions.Item>
            </Descriptions>
            {conflictData.conflicting[0].instanceId ? (
              <Text
                type="success"
                style={{ display: 'block', marginTop: 16 }}
              >
                将复用当前实例，自动切换到新部署方案（无需重新抢机器）
              </Text>
            ) : (
              <Text
                type="danger"
                style={{ display: 'block', marginTop: 16 }}
              >
                确认后将停止当前运行的实例并重新部署新方案。
              </Text>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default BookingPage;
