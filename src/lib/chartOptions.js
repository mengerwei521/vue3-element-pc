// utils/chartOptions.js
/**
 * @desc 线图
 * @param {Object} data  具体数据 {title:'',list:[{value:xx,name:xx}]}
 * @return {object} config 返回饼图的配置项
 */
export const handleLineChartFn = (data = {}, config = {}) => {
  let options = {
    has_data: data?.list?.length > 0 || config?.series?.length > 0,// 是否有数据
    title: config.title || {
      text: data.title || "",
      left: 0,
      top: 0,
      textStyle: {
        color: '#010101',
        fontWeight: 'normal',
        fontSize: 16,
      }
    },
    tooltip: config.tooltip || {
      trigger: 'axis',
      axisPointer: {
        type: 'shadow'
      },
    },
    legend: config.legend || {
      right: 10,
      top: 10,
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 35,
      textStyle: {
        padding: [0, 0, 0, 6],
      },
    },
    grid: config.grid || {
      top: 30,
      left: 10,
      right: 10,
      bottom: 10,
      containLabel: true,
    },
    color: config.color || ['#5470c6', '#91cc75', '#fac858', '#ee6666', '#73c0de', '#3ba272', '#fc8452', '#9a60b4', '#ea7ccc'],
    dataZoom: config.dataZoom || [
      {
        type: "inside",
        startValue: data?.list?.length - 5,
        endValue: data?.list?.length,
        zoomLock: true,
      },
    ],
    xAxis: config.xAxis || [
      {
        data: data?.list?.map(item => item.name),
        axisTick: {
          alignWithLabel: true
        },
        axisLabel: {
          interval: 0,
        }
      }
    ],
    yAxis: config.yAxis || [
      {
        type: 'value',
      }
    ],
    series: config.series || [
      {
        name: data.title || "",
        type: 'line',
        data: data?.list?.map(item => item.value)
      }
    ]
  };

  return options
}
