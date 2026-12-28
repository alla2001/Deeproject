/** The model's files, pinned to one revision and checked after downloading. */
export const MODEL_URL =
  'https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/807c281c25368b8024e1df34c29a03c010a0085e/'

export const MODEL_FILES: { name: string; size: number; sha256: string }[] = [
  { name: 'vocab.txt', size: 93_939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  { name: 'nemo128.onnx', size: 139_764, sha256: 'a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f' },
  {
    name: 'decoder_joint-model.int8.onnx',
    size: 18_202_004,
    sha256: 'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70'
  },
  {
    name: 'encoder-model.int8.onnx',
    size: 652_183_999,
    sha256: '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09'
  }
]
