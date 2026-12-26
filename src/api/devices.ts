import type { FastifyInstance } from 'fastify';
import {
  getDeviceActivity,
  getJoinRequests,
  getDeviceProfile,
  getDeviceFCntTimeline,
  getDevicePacketIntervals,
  getDeviceSignalTrends,
  getDeviceDistributions,
  getDevicePacketLoss,
  getJoinRequestsByJoinEui,
  getJoinEuiTimeline,
  getCsDeviceByEui,
  getCsDeviceProfile,
  getCsDeviceActivity,
  getCsDeviceSignalTrends,
  getCsDeviceDistributions,
  getCsDeviceFCntTimeline,
  getCsDevicePacketIntervals,
  getCsDevicePacketLoss,
  getCsRecentPackets,
} from '../db/queries.js';
import { getDeviceDutyCycle, getCsDeviceDutyCycle } from '../db/duty-cycle.js';

export async function deviceRoutes(fastify: FastifyInstance): Promise<void> {
  // Get device activity
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string; gateway_id?: string };
  }>('/api/devices/:devaddr', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const gatewayId = request.query.gateway_id || null;
    const activity = await getDeviceActivity(request.params.devaddr.toUpperCase(), hours, gatewayId);
    return { activity };
  });

  // Get join requests
  fastify.get<{
    Querystring: { gateway_id?: string; hours?: string; limit?: string; group_name?: string };
  }>('/api/joins', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const limit = parseInt(request.query.limit ?? '100', 10);
    const gatewayId = request.query.gateway_id || null;
    const groupName = request.query.group_name || null;
    const joins = await getJoinRequests(gatewayId, hours, limit, groupName);
    return { joins };
  });

  // Get device profile summary
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string; gateway_id?: string };
  }>('/api/devices/:devaddr/profile', async (request, reply) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const gatewayId = request.query.gateway_id || null;
    const profile = await getDeviceProfile(request.params.devaddr.toUpperCase(), hours, gatewayId);
    if (!profile) {
      reply.code(404);
      return { error: 'Device not found' };
    }
    return { profile };
  });

  // Get device FCnt timeline
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string };
  }>('/api/devices/:devaddr/fcnt-timeline', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const timeline = await getDeviceFCntTimeline(request.params.devaddr.toUpperCase(), hours);
    return { timeline };
  });

  // Get device packet intervals histogram
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string };
  }>('/api/devices/:devaddr/intervals', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const intervals = await getDevicePacketIntervals(request.params.devaddr.toUpperCase(), hours);
    return { intervals };
  });

  // Get device signal trends (RSSI/SNR over time)
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string; interval?: string; gateway_id?: string };
  }>('/api/devices/:devaddr/signal-trends', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const interval = request.query.interval ?? '1h';
    const gatewayId = request.query.gateway_id || null;
    const trends = await getDeviceSignalTrends(request.params.devaddr.toUpperCase(), hours, interval, gatewayId);
    return { trends };
  });

  // Get device distributions (SF and frequency breakdown)
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string; gateway_id?: string };
  }>('/api/devices/:devaddr/distributions', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const gatewayId = request.query.gateway_id || null;
    const distributions = await getDeviceDistributions(request.params.devaddr.toUpperCase(), hours, gatewayId);
    return { distributions };
  });

  // Get device packet loss stats
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string; gateway_id?: string };
  }>('/api/devices/:devaddr/packet-loss', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const gatewayId = request.query.gateway_id || null;
    const loss = await getDevicePacketLoss(request.params.devaddr.toUpperCase(), hours, gatewayId);
    return { loss };
  });

  // Get device duty cycle per European sub-band, all gateways together
  fastify.get<{
    Params: { devaddr: string };
    Querystring: { hours?: string };
  }>('/api/devices/:devaddr/duty-cycle', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const bands = await getDeviceDutyCycle(request.params.devaddr.toUpperCase(), hours);
    return { bands };
  });

  // Get join requests grouped by JoinEUI
  fastify.get<{
    Querystring: { gateway_id?: string; hours?: string };
  }>('/api/joins/by-eui', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const gatewayId = request.query.gateway_id || null;
    const groups = await getJoinRequestsByJoinEui(gatewayId, hours);
    return { groups };
  });

  // Get timeline for specific JoinEUI
  fastify.get<{
    Params: { joinEui: string };
    Querystring: { hours?: string };
  }>('/api/joins/eui/:joinEui/timeline', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const timeline = await getJoinEuiTimeline(request.params.joinEui.toUpperCase(), hours);
    return { timeline };
  });

  // ===== ChirpStack device endpoints =====

  // Get CS device by EUI
  fastify.get<{
    Params: { deveui: string };
  }>('/api/cs-devices/by-eui/:deveui', async (request, reply) => {
    const device = await getCsDeviceByEui(request.params.deveui.toUpperCase());
    if (!device) {
      reply.code(404);
      return { error: 'Device not found' };
    }
    return { device };
  });

  // Get CS device profile
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/profile', async (request, reply) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const profile = await getCsDeviceProfile(request.params.deveui.toUpperCase(), hours);
    if (!profile) {
      reply.code(404);
      return { error: 'Device not found' };
    }
    return { profile };
  });

  // Get CS device activity
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/activity', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const activity = await getCsDeviceActivity(request.params.deveui.toUpperCase(), hours);
    return { activity };
  });

  // Get CS device signal trends
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/signal-trends', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const trends = await getCsDeviceSignalTrends(request.params.deveui.toUpperCase(), hours);
    return { trends };
  });

  // Get CS device distributions
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/distributions', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const distributions = await getCsDeviceDistributions(request.params.deveui.toUpperCase(), hours);
    return { distributions };
  });

  // Get CS device FCnt timeline
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/fcnt-timeline', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const timeline = await getCsDeviceFCntTimeline(request.params.deveui.toUpperCase(), hours);
    return { timeline };
  });

  // Get CS device packet intervals
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/intervals', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const intervals = await getCsDevicePacketIntervals(request.params.deveui.toUpperCase(), hours);
    return { intervals };
  });

  // Get CS device packet loss
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/packet-loss', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const loss = await getCsDevicePacketLoss(request.params.deveui.toUpperCase(), hours);
    return { loss };
  });

  // Get CS device duty cycle per European sub-band
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string };
  }>('/api/cs-devices/:deveui/duty-cycle', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const bands = await getCsDeviceDutyCycle(request.params.deveui.toUpperCase(), hours);
    return { bands };
  });

  // Get recent CS device packets
  fastify.get<{
    Params: { deveui: string };
    Querystring: { hours?: string; limit?: string };
  }>('/api/cs-devices/:deveui/packets', async (request) => {
    const limit = parseInt(request.query.limit ?? '200', 10);
    // Asked for this device: it used to take the last packets of all devices, then filter
    const packets = await getCsRecentPackets(limit, null, request.params.deveui);
    return { packets };
  });
}
