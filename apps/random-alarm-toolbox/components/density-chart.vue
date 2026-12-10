<template>
  <view class="chart-wrap">
    <canvas
      class="chart-canvas"
      :canvas-id="canvasId"
      :id="canvasId"
      :style="{ width: widthRpx + 'rpx', height: heightRpx + 'rpx' }"
    ></canvas>
  </view>
</template>

<script>
import { densityCurve } from '../common/core/strategies.js';

export default {
  name: 'DensityChart',
  props: {
    canvasId: { type: String, default: 'density' },
    strategyId: { type: String, default: 'beta-tilt' },
    params: { type: Object, default: () => ({}) },
    ratio: { type: Number, default: 0 },
    headGuard: { type: Number, default: 0 },
    tailGuard: { type: Number, default: 0 },
    startLabel: { type: String, default: '' },
    endLabel: { type: String, default: '' },
    markerLabel: { type: String, default: '' },
    widthRpx: { type: Number, default: 640 },
    heightRpx: { type: Number, default: 170 },
    showMarker: { type: Boolean, default: true }
  },
  watch: {
    strategyId() {
      this.redraw();
    },
    ratio() {
      this.redraw();
    },
    params: {
      deep: true,
      handler() {
        this.redraw();
      }
    }
  },
  mounted() {
    this.redraw();
  },
  methods: {
    redraw() {
      // 等一帧，确保 canvas 已经拿到真实尺寸
      setTimeout(() => this.paint(), 30);
    },
    paint() {
      let ctx;
      try {
        ctx = uni.createCanvasContext(this.canvasId, this);
      } catch (e) {
        return;
      }
      if (!ctx) return;

      const W = uni.upx2px(this.widthRpx);
      const H = uni.upx2px(this.heightRpx);
      const labelH = 26;
      const plotH = H - labelH;
      const topPad = 8;

      ctx.clearRect(0, 0, W, H);

      // 头尾保护带
      const hg = Math.max(0, Math.min(0.4, Number(this.headGuard) || 0));
      const tg = Math.max(0, Math.min(0.4, Number(this.tailGuard) || 0));
      ctx.setFillStyle('#F4F1EB');
      if (hg > 0) ctx.fillRect(0, 0, W * hg, plotH);
      if (tg > 0) ctx.fillRect(W * (1 - tg), 0, W * tg, plotH);

      // 基线
      ctx.setStrokeStyle('#E9E5DE');
      ctx.setLineWidth(1);
      ctx.beginPath();
      ctx.moveTo(0, plotH + 0.5);
      ctx.lineTo(W, plotH + 0.5);
      ctx.stroke();

      let curve = [];
      try {
        curve = densityCurve(this.strategyId, this.params, 90);
      } catch (e) {
        curve = [[0, 0], [1, 0]];
      }

      const pointY = (y) => plotH - 4 - y * (plotH - topPad - 8);

      // 面积
      ctx.beginPath();
      ctx.moveTo(0, plotH);
      curve.forEach((d) => {
        ctx.lineTo(d[0] * W, pointY(d[1]));
      });
      ctx.lineTo(W, plotH);
      ctx.closePath();
      ctx.setFillStyle('rgba(240,86,43,0.10)');
      ctx.fill();

      // 曲线
      ctx.beginPath();
      curve.forEach((d, i) => {
        const x = d[0] * W;
        const y = pointY(d[1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.setStrokeStyle('#F0562B');
      ctx.setLineWidth(2.5);
      ctx.setLineJoin('round');
      ctx.stroke();

      // 本次落点
      const r = Number(this.ratio);
      if (this.showMarker && r > 0 && r < 1) {
        const mx = Math.max(2, Math.min(W - 2, r * W));
        let my = plotH;
        for (let i = 0; i < curve.length - 1; i++) {
          if (mx / W >= curve[i][0] && mx / W <= curve[i + 1][0]) {
            const t = (mx / W - curve[i][0]) / (curve[i + 1][0] - curve[i][0] || 1);
            my = pointY(curve[i][1] * (1 - t) + curve[i + 1][1] * t);
            break;
          }
        }
        ctx.setStrokeStyle('rgba(22,24,26,0.28)');
        ctx.setLineWidth(1.5);
        ctx.beginPath();
        ctx.moveTo(mx, 4);
        ctx.lineTo(mx, plotH);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
        ctx.setFillStyle('#16181A');
        ctx.fill();

        if (this.markerLabel) {
          const tx = Math.max(34, Math.min(W - 34, mx));
          ctx.setFontSize(10);
          ctx.setTextAlign('center');
          ctx.setFillStyle('#16181A');
          ctx.fillText(this.markerLabel, tx, Math.min(plotH - 6, my - 10));
        }
      }

      // 两端时间
      ctx.setFontSize(10);
      ctx.setFillStyle('#A8ABAE');
      if (this.startLabel) {
        ctx.setTextAlign('left');
        ctx.fillText(this.startLabel, 2, H - 6);
      }
      if (this.endLabel) {
        ctx.setTextAlign('right');
        ctx.fillText(this.endLabel, W - 2, H - 6);
      }

      ctx.draw();
    }
  }
};
</script>

<style scoped>
.chart-wrap {
  width: 100%;
  display: flex;
  justify-content: center;
}
.chart-canvas {
  display: block;
}
</style>
