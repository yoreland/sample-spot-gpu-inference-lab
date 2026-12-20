"""Unit tests for region-group selection (API validation + poller routing).

Run from cdk/: python3 -m unittest discover -s lambda/tests -v
Uses only the standard library and stubbed AWS clients; no AWS calls are made.
"""

import importlib.util
import json
import os
import sys
import unittest
from unittest import mock

from botocore.exceptions import ClientError

HERE = os.path.dirname(os.path.abspath(__file__))
LAMBDA_DIR = os.path.dirname(HERE)

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
# Skip the poller's import-time STS call.
os.environ.setdefault("AWS_LAMBDA_FUNCTION_NAME", "unit-test")


def _load(name: str, subdir: str):
    path = os.path.join(LAMBDA_DIR, subdir, "handler.py")
    sys.path.insert(0, os.path.join(LAMBDA_DIR, subdir))
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.pop(0)


api = _load("api_handler", "api")
poller = _load("poller_handler", "poller")


class ParseRegionGroupsTest(unittest.TestCase):
    def test_missing_field_defaults_to_us(self):
        self.assertEqual(api._parse_region_groups(None), (["us"], None))

    def test_valid_and_deduplicated(self):
        self.assertEqual(api._parse_region_groups(["eu", "us", "eu"]), (["eu", "us"], None))

    def test_rejects_bad_values(self):
        for bad in ([], "ap", ["apac"], ["us", 1], [None], {"ap": 1}, ["all"]):
            groups, error = api._parse_region_groups(bad)
            self.assertIsNone(groups, bad)
            self.assertTrue(error, bad)

    def test_create_booking_returns_400_before_touching_dynamodb(self):
        with mock.patch.object(api, "_get_booking_table") as table, \
                mock.patch.object(api, "get_plan") as get_plan:
            resp = api.create_booking({"deploymentPlan": "x", "regionGroups": ["mars"]})
        self.assertEqual(resp["statusCode"], 400)
        self.assertIn("allowedRegionGroups", json.loads(resp["body"]))
        table.assert_not_called()
        get_plan.assert_not_called()

    def test_booking_model_stores_region_groups(self):
        from models import Booking  # noqa: E402  (api dir already on sys.path via handler)
        self.assertEqual(Booking(regionGroups=["ap"]).to_dict()["regionGroups"], ["ap"])


class PollerRegionsTest(unittest.TestCase):
    def test_legacy_booking_uses_legacy_regions(self):
        self.assertEqual(poller._regions_for_booking({}), poller.REGIONS)
        self.assertEqual(poller.REGIONS, ["us-east-1", "us-east-2", "us-west-2"])

    def test_selected_groups_only(self):
        regions = poller._regions_for_booking({"regionGroups": ["ap", "eu"]})
        self.assertEqual(regions[:3], poller.REGION_GROUPS["ap"])
        self.assertTrue(all(r.startswith(("ap-", "eu-")) for r in regions))

    def test_az_discovery_cached_and_falls_back(self):
        poller._AZ_CACHE.clear()
        ec2 = mock.Mock()
        ec2.describe_instance_type_offerings.return_value = {
            "InstanceTypeOfferings": [{"Location": "ap-northeast-1c"}, {"Location": "ap-northeast-1a"}]
        }
        self.assertEqual(poller._get_azs(ec2, "ap-northeast-1", "p6-b300.48xlarge"),
                         ["ap-northeast-1a", "ap-northeast-1c"])
        poller._get_azs(ec2, "ap-northeast-1", "p6-b300.48xlarge")
        self.assertEqual(ec2.describe_instance_type_offerings.call_count, 1)

        broken = mock.Mock()
        broken.describe_instance_type_offerings.side_effect = ClientError(
            {"Error": {"Code": "UnauthorizedOperation", "Message": "x"}}, "DescribeInstanceTypeOfferings")
        self.assertEqual(poller._get_azs(broken, "us-east-1", "p6-b300.48xlarge"), ["us-east-1a"])

    def test_no_subnet_map_config_means_empty_map(self):
        self.assertEqual(poller._load_subnet_map(""), {})
        self.assertEqual(poller.SUBNET_MAP, {})  # SUBNET_MAP_CONFIG is unset in tests

    def test_us_az_uses_default_vpc_without_config(self):
        poller._SUBNET_CACHE.clear()
        ec2 = mock.Mock()
        ec2.describe_subnets.return_value = {"Subnets": [{"SubnetId": "subnet-default1a"}]}
        self.assertEqual(poller._get_subnet(ec2, "us-east-1a"), "subnet-default1a")
        filters = ec2.describe_subnets.call_args.kwargs["Filters"]
        self.assertIn({"Name": "availability-zone", "Values": ["us-east-1a"]}, filters)
        self.assertIn({"Name": "default-for-az", "Values": ["true"]}, filters)
        ec2.describe_subnets.return_value = {"Subnets": []}
        self.assertEqual(poller._get_subnet(ec2, "eu-west-2d"), "")

    def test_subnet_map_config_takes_priority(self):
        poller._SUBNET_CACHE.clear()
        parsed = poller._load_subnet_map(" us-east-1a = subnet-aaa ,us-west-2b=subnet-bbb,bad,x=")
        self.assertEqual(parsed, {"us-east-1a": "subnet-aaa", "us-west-2b": "subnet-bbb"})
        ec2 = mock.Mock()
        with mock.patch.object(poller, "SUBNET_MAP", parsed):
            self.assertEqual(poller._get_subnet(ec2, "us-east-1a"), "subnet-aaa")
        ec2.describe_subnets.assert_not_called()

    def test_security_group_created_when_missing(self):
        ec2 = mock.Mock()
        ec2.describe_security_groups.return_value = {"SecurityGroups": []}
        ec2.describe_vpcs.return_value = {"Vpcs": [{"VpcId": "vpc-1"}]}
        ec2.create_security_group.return_value = {"GroupId": "sg-new"}
        self.assertEqual(poller._get_security_group(ec2), "sg-new")
        kwargs = ec2.create_security_group.call_args.kwargs
        self.assertEqual(kwargs["GroupName"], "tpot-bench-noingress-sg")
        self.assertEqual(kwargs["VpcId"], "vpc-1")
        ec2.authorize_security_group_ingress.assert_not_called()

    def test_existing_security_group_reused(self):
        ec2 = mock.Mock()
        ec2.describe_security_groups.return_value = {"SecurityGroups": [{"GroupId": "sg-old"}]}
        self.assertEqual(poller._get_security_group(ec2), "sg-old")
        ec2.create_security_group.assert_not_called()

    def test_handler_only_launches_in_selected_groups(self):
        booking = {"bookingId": "b1", "instanceType": "p6-b300.48xlarge",
                   "deploymentPlan": "p", "status": "polling", "regionGroups": ["eu"]}
        table = mock.Mock()
        table.scan.return_value = {"Items": [booking]}
        clients = []

        def fake_client(service, region_name=None):
            c = mock.Mock()
            c.region = region_name
            clients.append((service, region_name))
            return c

        with mock.patch.object(poller.boto3, "resource") as res, \
                mock.patch.object(poller.boto3, "client", side_effect=fake_client), \
                mock.patch.object(poller, "_get_azs", return_value=[]):
            res.return_value.Table.return_value = table
            poller.handler({}, None)
        ec2_regions = [r for s, r in clients if s == "ec2"]
        self.assertEqual(ec2_regions, poller.REGION_GROUPS["eu"])


if __name__ == "__main__":
    unittest.main()
