import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'   // 渲染器（Canvas）
import { PieChart, LineChart } from 'echarts/charts' // 图表类型
import {
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
} from 'echarts/components' // 组件（标题、提示、图例等）
use([
  CanvasRenderer,
  PieChart,
  LineChart,
  TitleComponent,
  TooltipComponent,
  DataZoomComponent,
  LegendComponent,
  GridComponent,
])
