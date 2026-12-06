<template>
  <div class="echarts function_flex">
    <div class="echarts-header" v-if="title || subtitle">
      <div class="echarts-header-title" v-if="title">{{ title }}</div>
      <div class="echarts-header-subtitle" v-if="subtitle">{{ subtitle }}</div>
    </div>
    <div class="echarts-content function_flex">
      <template v-if="option?.series?.length">
        <v-chart class="chart function_flex" :option="option" autoresize />
      </template>
      <template v-else>
        <div class="no-data">{{ noDataText }}</div>
      </template>
    </div>
  </div>
</template>

<script setup>
import VChart from 'vue-echarts'
defineOptions({ name: 'CustomEcharts' })
// ✅ 定义 props（接收父组件传进来的数据）
const props = defineProps({
  title: {
    type: String,
    default: '',
  },
  subtitle: {
    type: String,
    default: '',
  },
  option: {
    type: Object,
    default: () => ({}),
  },
  noDataText: {
    type: String,
    default: '暂无数据',
  },
})
</script>

<style lang="less" scoped>
.echarts {
  .echarts-header {
    flex-shrink: 0;
    color: #333;
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
    &-title {
      font-size: 18px;
      font-weight: 600;
    }
    &-subtitle {
    }
  }
  .echarts-content {
    .no-data {
      min-height: 200px;
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #999;
    }
  }
}
</style>
