import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { useApp } from '@/lib/store';

echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

export function EChartBox({ option, height = 280, className = '' }: { option: EChartsCoreOption; height?: number; className?: string }) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const { dark } = useApp();

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const fg = dark ? '#e5e2dc' : '#1f2937';
    const muted = dark ? '#a39e98' : '#6b7280';
    const border = dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)';
    chart.setOption(
      {
        backgroundColor: 'transparent',
        textStyle: { color: fg, fontFamily: 'Inter, system-ui, sans-serif' },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: dark ? '#232321' : '#ffffff',
          borderColor: border,
          textStyle: { color: fg, fontSize: 12 },
        },
        legend: { textStyle: { color: muted, fontSize: 11 }, top: 0 },
        ...option,
      },
      true,
    );
  }, [option, dark]);

  return <div ref={elRef} className={`overflow-hidden ${className}`} style={{ width: '100%', height }} />;
}
